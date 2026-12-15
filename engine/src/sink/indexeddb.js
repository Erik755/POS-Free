// IndexedDB byte sink: the browser adapter.
//
// Same interface as the filesystem sink, so the engine's log, snapshots and
// recovery are identical in the browser and in Node. IndexedDB is where the
// bytes land; it is not where the database semantics come from. There is no
// fsync in IndexedDB, and there does not need to be one: a transaction that
// completes is durable when the browser says it is, and the engine only treats
// a record as committed after the sink's write resolves.
//
// Not exercised by the Node test suite (Node has no IndexedDB). It is a thin
// adapter over the same interface the tests cover.

const DB_NAME = 'pos-free-engine';
const STORE = 'files';

function request(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('indexeddb transaction aborted'));
  });
}

export class IndexedDbSink {
  constructor({ name = DB_NAME, factory = globalThis.indexedDB } = {}) {
    if (!factory) throw new Error('IndexedDbSink: no indexedDB in this environment');
    this.kind = 'indexeddb';
    this.name = name;
    this.factory = factory;
    this.db = null;
  }

  async ready() {
    if (this.db) return this.db;
    this.db = await new Promise((resolve, reject) => {
      const open = this.factory.open(this.name, 1);
      open.onupgradeneeded = () => {
        const db = open.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    return this.db;
  }

  async list() {
    const db = await this.ready();
    const tx = db.transaction(STORE, 'readonly');
    const keys = await request(tx.objectStore(STORE).getAllKeys());
    await transactionDone(tx);
    return keys.map(String).sort();
  }

  async exists(name) {
    return (await this.size(name)) >= 0;
  }

  async size(name) {
    const bytes = await this.read(name);
    return bytes ? bytes.length : -1;
  }

  async read(name) {
    const db = await this.ready();
    const tx = db.transaction(STORE, 'readonly');
    const value = await request(tx.objectStore(STORE).get(name));
    await transactionDone(tx);
    if (value === undefined) return null;
    return value instanceof Uint8Array ? value : new Uint8Array(value);
  }

  async write(name, bytes) {
    const db = await this.ready();
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(new Uint8Array(bytes), name);
    await transactionDone(tx);
  }

  async append(name, bytes) {
    const current = (await this.read(name)) || new Uint8Array(0);
    const next = new Uint8Array(current.length + bytes.length);
    next.set(current, 0);
    next.set(bytes, current.length);
    await this.write(name, next);
  }

  async rename(from, to) {
    const bytes = await this.read(from);
    if (!bytes) throw new Error(`indexeddb sink: no such file ${from}`);
    await this.write(to, bytes);
    await this.remove(from);
  }

  async remove(name) {
    const db = await this.ready();
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(name);
    await transactionDone(tx);
  }

  async syncDir() {}

  async open(name) {
    const sink = this;
    return {
      name,
      size: async () => Math.max(0, await sink.size(name)),
      readAll: async () => (await sink.read(name)) || new Uint8Array(0),
      writeAt: async (offset, bytes) => {
        const current = (await sink.read(name)) || new Uint8Array(0);
        const needed = offset + bytes.length;
        const next = current.length >= needed ? current : (() => {
          const grown = new Uint8Array(needed);
          grown.set(current, 0);
          return grown;
        })();
        next.set(bytes, offset);
        await sink.write(name, next);
      },
      append: async (bytes) => {
        await sink.append(name, bytes);
      },
      fsync: async () => {},
      truncate: async (length) => {
        const current = (await sink.read(name)) || new Uint8Array(0);
        await sink.write(name, current.subarray(0, length));
      },
      close: async () => {},
    };
  }
}
