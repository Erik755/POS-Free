// In-memory byte sink used by the unit tests and by anyone who wants the engine
// semantics without touching a disk. Bytes are copied, so a caller cannot mutate
// stored state behind the engine's back.

export class MemorySink {
  constructor() {
    this.files = new Map();
    this.kind = 'memory';
    this.writes = 0;
    this.fsyncs = 0;
  }

  async list() {
    return [...this.files.keys()].sort();
  }

  async exists(name) {
    return this.files.has(name);
  }

  async size(name) {
    return this.files.has(name) ? this.files.get(name).length : -1;
  }

  async read(name) {
    const bytes = this.files.get(name);
    return bytes ? new Uint8Array(bytes) : null;
  }

  async write(name, bytes) {
    this.files.set(name, new Uint8Array(bytes));
    this.writes += 1;
    this.fsyncs += 1;
  }

  async append(name, bytes) {
    const previous = this.files.get(name) || new Uint8Array(0);
    const next = new Uint8Array(previous.length + bytes.length);
    next.set(previous, 0);
    next.set(bytes, previous.length);
    this.files.set(name, next);
    this.writes += 1;
    this.fsyncs += 1;
  }

  async rename(from, to) {
    const bytes = this.files.get(from);
    if (!bytes) throw new Error(`memory sink: no such file ${from}`);
    this.files.delete(from);
    this.files.set(to, bytes);
  }

  async remove(name) {
    this.files.delete(name);
  }

  async syncDir() {}

  async open(name) {
    if (!this.files.has(name)) this.files.set(name, new Uint8Array(0));
    const sink = this;
    return {
      name,
      size: () => sink.files.get(name).length,
      readAll: () => new Uint8Array(sink.files.get(name)),
      writeAt: (offset, bytes) => {
        const current = sink.files.get(name);
        const needed = offset + bytes.length;
        const next = current.length >= needed ? current : (() => {
          const grown = new Uint8Array(needed);
          grown.set(current, 0);
          return grown;
        })();
        next.set(bytes, offset);
        sink.files.set(name, next);
      },
      append: (bytes) => {
        const current = sink.files.get(name);
        const next = new Uint8Array(current.length + bytes.length);
        next.set(current, 0);
        next.set(bytes, current.length);
        sink.files.set(name, next);
      },
      fsync: () => {
        sink.fsyncs += 1;
      },
      truncate: (length) => {
        const current = sink.files.get(name);
        sink.files.set(name, current.subarray(0, length));
      },
      close: () => {},
    };
  }
}
