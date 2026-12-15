// The database.
//
// Durability model
// ----------------
// A transaction is one log record: a framed, checksummed, self-contained set of
// resolved operations. Commit writes the record and fsyncs before the in-memory
// state changes, so a transaction that returned to the caller survives a kill and
// one that did not may be absent but is never half-applied.
//
// Recovery model
// --------------
// Open reads the newest valid snapshot, replays the log from the point the
// snapshot covers, stops at the first record that is incomplete or fails its
// checksum, truncates the log back to the end of the last valid record, and
// rebuilds the secondary indexes from the records it replayed. Nothing that
// recovery needs is stored anywhere except the snapshot and the log.

import { crashPoint } from './crashpoints.js';
import {
  FRAME_OVERHEAD,
  HEADER_BYTES,
  LOG_MAGIC,
  SNAPSHOT_MAGIC,
  decodeBlob,
  decodeJson,
  encodeBlob,
  encodeJson,
  fileHeader,
  frameRecord,
  hasValidHeader,
  scanRecords,
} from './record.js';
import { Indexes } from './indexes.js';
import { MIGRATIONS, SCHEMA_VERSION, stepFrom, stepTo } from './migrations.js';
import { COLLECTIONS, applyOps, assertCollection, createEmptyState, deserializeState, digest, digestString, serializeState } from './state.js';

const LOG_PATTERN = /^log-(\d+)\.log$/;
const SNAPSHOT = 'snapshot';
const SNAPSHOT_TMP = 'snapshot.tmp';

function logName(generation) {
  return `log-${generation}.log`;
}

function cloneDoc(doc) {
  if (typeof structuredClone === 'function') return structuredClone(doc);
  return JSON.parse(JSON.stringify(doc));
}

class Transaction {
  constructor(db) {
    this.db = db;
    this.ops = [];
    this.rolledBack = false;
    this.sealed = false;
  }

  put(collection, doc) {
    if (this.sealed) throw new Error('transaction already finished');
    assertCollection(collection);
    if (!doc || doc.id === undefined || doc.id === null) {
      throw new Error('every document needs an id');
    }
    const copy = cloneDoc(doc);
    this.ops.push({ op: 'put', c: collection, id: copy.id, doc: copy });
    return copy;
  }

  delete(collection, id) {
    if (this.sealed) throw new Error('transaction already finished');
    assertCollection(collection);
    this.ops.push({ op: 'delete', c: collection, id });
  }

  /** Read your own writes inside the transaction, then fall through to committed state. */
  get(collection, id) {
    assertCollection(collection);
    for (let i = this.ops.length - 1; i >= 0; i -= 1) {
      const op = this.ops[i];
      if (op.c === collection && op.id === id) return op.op === 'put' ? op.doc : undefined;
    }
    return this.db.state.collections[collection].get(id);
  }

  rollback() {
    this.rolledBack = true;
  }
}

export class Database {
  constructor({ sink, compactEvery = 0, onEvent = null }) {
    if (!sink) throw new Error('openDatabase needs a sink');
    this.sink = sink;
    this.state = createEmptyState();
    this.indexes = new Indexes();
    this.logHandle = null;
    this.logGeneration = 0;
    this.logOffset = 0;
    this.sequence = 0;
    this.closed = false;
    this.busy = false;
    this.failed = null;
    this.compactEvery = compactEvery;
    this.commitsSinceCompaction = 0;
    this.onEvent = onEvent || (() => {});
    this.stats = {
      opens: 0,
      commits: 0,
      rollbacks: 0,
      recordsReplayed: 0,
      discardedBytes: 0,
      truncations: 0,
      snapshots: 0,
      compactions: 0,
      migrations: 0,
      lastRecoveryMs: 0,
    };
  }

  // ---------------------------------------------------------------- recovery

  async _recover() {
    const started = performance.now();
    const files = await this.sink.list();
    const logFiles = files
      .map((name) => ({ name, match: LOG_PATTERN.exec(name) }))
      .filter((entry) => entry.match)
      .map((entry) => ({ name: entry.name, generation: Number(entry.match[1]) }))
      .sort((a, b) => a.generation - b.generation);

    // The snapshot is replaced by an atomic rename, so it is either the old one
    // or the new one and never a partial file. If it does not decode, the bytes
    // are damaged and the engine refuses to guess: it throws instead of opening
    // an empty database and calling that recovery.
    let snapshot = null;
    if (files.includes(SNAPSHOT)) {
      snapshot = decodeBlob(await this.sink.read(SNAPSHOT), SNAPSHOT_MAGIC);
      if (!snapshot) {
        throw new Error(
          'recovery: the snapshot file failed its checksum and the log alone cannot rebuild the state; refusing to open an empty database',
        );
      }
    }

    let replayGeneration = null;
    let replayFrom = 0;
    let replayNames = [];

    if (snapshot) {
      this.state = deserializeState(snapshot.state);
      this.sequence = snapshot.sequence || 0;
      const generation = snapshot.logGeneration;
      const next = logFiles.find((entry) => entry.generation === generation + 1);
      const current = logFiles.find((entry) => entry.generation === generation);
      if (next) {
        replayGeneration = next.generation;
        replayFrom = HEADER_BYTES;
        replayNames = [next.name];
      } else if (current) {
        replayGeneration = current.generation;
        replayFrom = snapshot.logOffset;
        replayNames = [current.name];
      } else if (logFiles.length === 0) {
        replayGeneration = generation + 1;
        replayFrom = HEADER_BYTES;
        replayNames = [];
      } else {
        throw new Error(
          `recovery: snapshot covers log generation ${generation} but no log-${generation}.log or log-${generation + 1}.log is present`,
        );
      }
    } else if (logFiles.length === 0) {
      replayGeneration = 1;
      replayFrom = HEADER_BYTES;
      replayNames = [];
    } else {
      if (logFiles[0].generation !== 1) {
        throw new Error(
          `recovery: logs start at generation ${logFiles[0].generation} with no snapshot; the base state is missing`,
        );
      }
      replayGeneration = logFiles[logFiles.length - 1].generation;
      replayFrom = HEADER_BYTES;
      replayNames = logFiles.map((entry) => entry.name);
    }

    this.logGeneration = replayGeneration;

    let replayed = 0;
    let validEnd = HEADER_BYTES;
    let lastName = null;

    for (const name of replayNames) {
      let bytes = await this.sink.read(name);
      if (!bytes) bytes = new Uint8Array(0);
      if (!hasValidHeader(bytes, LOG_MAGIC)) {
        if (bytes.length === 0) {
          await this.sink.write(name, fileHeader(LOG_MAGIC));
          bytes = await this.sink.read(name);
        } else {
          throw new Error(`recovery: ${name} has no valid engine header`);
        }
      }
      const from = name === replayNames[replayNames.length - 1] ? replayFrom : HEADER_BYTES;
      const body = bytes.subarray(from);
      const scan = scanRecords(body);
      for (const payload of scan.payloads) {
        this._replayRecord(decodeJson(payload));
        replayed += 1;
      }
      validEnd = from + scan.validLength;
      if (scan.discardedBytes > 0) {
        await this._truncateLog(name, validEnd, scan.discardedBytes, scan.stopReason);
      }
      lastName = name;
    }

    const targetName = lastName || logName(replayGeneration);
    if (!lastName) {
      await this.sink.write(targetName, fileHeader(LOG_MAGIC));
    }
    this.logHandle = await this.sink.open(targetName);
    this.logOffset = lastWasReplayed(lastName, replayNames) ? validEnd : HEADER_BYTES;
    const logSize = await this.logHandle.size();
    if (logSize < this.logOffset) {
      throw new Error(
        `recovery: ${targetName} is shorter than the position the snapshot covers (${logSize} < ${this.logOffset})`,
      );
    }

    // A brand new database records its starting schema version, so a later
    // reader can tell "version 1 because it was created at 1" from "version 0
    // because nothing has been written yet".
    if (replayed === 0 && !snapshot) {
      await this._append({ t: 'init', version: 1, at: new Date().toISOString() });
      this.state.schemaVersion = 1;
    }

    // Logs older than the generation being replayed are fully covered by the
    // snapshot; drop them so the directory does not grow forever.
    if (snapshot) {
      for (const entry of logFiles) {
        if (entry.generation < replayGeneration) await this.sink.remove(entry.name);
      }
    }
    // A snapshot that was being written when the process died is a leftover.
    if (files.includes(SNAPSHOT_TMP)) await this.sink.remove(SNAPSHOT_TMP);

    this.indexes.rebuild(this.state);
    this.stats.recordsReplayed = replayed;
    this.stats.opens += 1;
    this.stats.lastRecoveryMs = performance.now() - started;
    this.onEvent({ type: 'open', replayed, generation: this.logGeneration, recoveryMs: this.stats.lastRecoveryMs });
    return this;
  }

  async _truncateLog(name, length, discardedBytes, reason) {
    const handle = await this.sink.open(name);
    try {
      await handle.truncate(length);
      await handle.fsync();
    } finally {
      await handle.close();
    }
    this.stats.discardedBytes += discardedBytes;
    this.stats.truncations += 1;
    this.onEvent({ type: 'truncate', name, keptBytes: length, discardedBytes, reason });
  }

  _replayRecord(record) {
    if (!record || typeof record !== 'object') return;
    if (record.t === 'init') {
      this.state.schemaVersion = record.version;
      return;
    }
    if (record.t === 'tx') {
      this.indexes.applyOps(this.state, record.ops);
      applyOps(this.state, record.ops);
      this.sequence = Math.max(this.sequence, record.seq || 0);
      return;
    }
    if (record.t === 'migrate') {
      this.indexes.applyOps(this.state, record.ops);
      applyOps(this.state, record.ops);
      this.state.schemaVersion = record.direction === 'down' ? record.from : record.to;
      return;
    }
    throw new Error(`recovery: unknown record type "${record.t}"`);
  }

  // ------------------------------------------------------------------ commit

  async commit(work) {
    if (this.closed) throw new Error('database is closed');
    if (this.failed) throw new Error(`database is unusable after an I/O error, reopen it: ${this.failed.message}`);
    if (this.busy) throw new Error('another commit is in flight');
    this.busy = true;
    try {
      const tx = new Transaction(this);
      try {
        await work(tx);
      } finally {
        tx.sealed = true;
      }
      if (tx.rolledBack) {
        this.stats.rollbacks += 1;
        return { committed: false, ops: 0 };
      }
      if (tx.ops.length === 0) {
        return { committed: true, ops: 0 };
      }
      const seq = this.sequence + 1;
      const record = { t: 'tx', seq, at: new Date().toISOString(), ops: tx.ops };
      let position;
      try {
        position = await this._append(record);
      } catch (error) {
        // A half written record followed by more writes would poison the log, so
        // the instance stops here and the next open recovers from the log.
        this.failed = error;
        throw error;
      }
      this.sequence = seq;
      this.indexes.applyOps(this.state, tx.ops);
      applyOps(this.state, tx.ops);
      crashPoint('index.update');
      this.commitsSinceCompaction += 1;
      if (this.compactEvery > 0 && this.commitsSinceCompaction >= this.compactEvery) {
        await this._compact();
      }
      return { committed: true, ops: tx.ops.length, offset: position.offset, bytes: position.bytes };
    } finally {
      this.busy = false;
    }
  }

  async _append(record) {
    const framed = frameRecord(encodeJson(record));
    const offset = this.logOffset;
    const half = Math.max(1, Math.floor(framed.length / 2));

    crashPoint('log.append.before');
    await this.logHandle.writeAt(offset, framed.subarray(0, half));
    crashPoint('log.append.partial');
    await this.logHandle.writeAt(offset + half, framed.subarray(half));
    crashPoint('log.append.after');
    crashPoint('log.flush.before');
    await this.logHandle.fsync();
    crashPoint('log.flush.after');

    this.logOffset = offset + framed.length;
    this.stats.commits += 1;
    return { offset, bytes: framed.length };
  }

  // --------------------------------------------------------------- snapshot

  async compact() {
    if (this.closed) throw new Error('database is closed');
    if (this.busy) throw new Error('cannot compact while a commit is in flight');
    this.busy = true;
    try {
      return await this._compact();
    } finally {
      this.busy = false;
    }
  }

  async _compact() {
    if (this.closed) throw new Error('database is closed');
    const generation = this.logGeneration;
    const offset = this.logOffset;
    const snapshot = {
      logGeneration: generation,
      logOffset: offset,
      sequence: this.sequence,
      schemaVersion: this.state.schemaVersion,
      at: new Date().toISOString(),
      state: serializeState(this.state),
    };
    const bytes = encodeBlob(SNAPSHOT_MAGIC, snapshot);

    crashPoint('snapshot.write.before');
    const tmp = await this.sink.open(SNAPSHOT_TMP);
    try {
      await tmp.truncate(0);
      const half = Math.max(1, Math.floor(bytes.length / 2));
      await tmp.writeAt(0, bytes.subarray(0, half));
      crashPoint('snapshot.write.partial');
      await tmp.writeAt(half, bytes.subarray(half));
      await tmp.fsync();
    } finally {
      await tmp.close();
    }
    crashPoint('snapshot.write.after');

    await this.sink.rename(SNAPSHOT_TMP, SNAPSHOT);
    crashPoint('snapshot.rotate.after');

    const verified = decodeBlob(await this.sink.read(SNAPSHOT), SNAPSHOT_MAGIC);
    if (!verified) throw new Error('compaction: the snapshot did not verify after it was written');

    const nextGeneration = generation + 1;
    const nextName = logName(nextGeneration);
    await this.sink.write(nextName, fileHeader(LOG_MAGIC));
    crashPoint('compaction.newlog.after');

    await this.logHandle.close();
    this.logHandle = await this.sink.open(nextName);
    this.logGeneration = nextGeneration;
    this.logOffset = HEADER_BYTES;

    await this.sink.remove(logName(generation));
    crashPoint('compaction.delete.after');

    this.commitsSinceCompaction = 0;
    this.stats.snapshots += 1;
    this.stats.compactions += 1;
    this.onEvent({ type: 'compact', generation: nextGeneration, snapshotBytes: bytes.length });
    return { generation: nextGeneration, snapshotBytes: bytes.length };
  }

  // -------------------------------------------------------------- migrations

  async migrate(target = SCHEMA_VERSION) {
    if (target > SCHEMA_VERSION) throw new Error(`unknown schema version ${target}`);
    while (this.state.schemaVersion < target) {
      const step = stepFrom(this.state.schemaVersion);
      if (!step) throw new Error(`no migration from schema version ${this.state.schemaVersion}`);
      await this._applyStep(step, 'up');
    }
    return this.state.schemaVersion;
  }

  async migrateDown(target = 1) {
    if (target < 1) throw new Error(`invalid schema version ${target}`);
    while (this.state.schemaVersion > target) {
      const step = stepTo(this.state.schemaVersion);
      if (!step) throw new Error(`no migration back from schema version ${this.state.schemaVersion}`);
      await this._applyStep(step, 'down');
    }
    return this.state.schemaVersion;
  }

  async _applyStep(step, direction) {
    const ops = direction === 'up' ? step.up(this.state) : step.down(this.state);
    const record = {
      t: 'migrate',
      id: step.id,
      from: step.from,
      to: step.to,
      direction,
      at: new Date().toISOString(),
      ops,
    };
    crashPoint('migration.step.before');
    await this._append(record);
    this.indexes.applyOps(this.state, ops);
    applyOps(this.state, ops);
    this.state.schemaVersion = direction === 'up' ? step.to : step.from;
    crashPoint('migration.step.after');
    this.stats.migrations += 1;
    this.onEvent({ type: 'migrate', id: step.id, direction, version: this.state.schemaVersion });
    return this.state.schemaVersion;
  }

  // ---------------------------------------------------------------- reading

  get(collection, id) {
    assertCollection(collection);
    return this.state.collections[collection].get(id);
  }

  all(collection) {
    assertCollection(collection);
    return [...this.state.collections[collection].values()];
  }

  count(collection) {
    assertCollection(collection);
    return this.state.collections[collection].size;
  }

  find(collection, predicate) {
    assertCollection(collection);
    const test = typeof predicate === 'function'
      ? predicate
      : (doc) => Object.entries(predicate || {}).every(([key, value]) => doc[key] === value);
    return [...this.state.collections[collection].values()].filter(test);
  }

  ordersForProduct(productId) {
    return this.indexes.ordersForProduct(productId).map((id) => this.state.collections.Order.get(id));
  }

  ordersOnDate(date) {
    return this.indexes.ordersOnDate(date).map((id) => this.state.collections.Order.get(id));
  }

  ordersInCut(cutId) {
    return this.indexes.ordersInCut(cutId).map((id) => this.state.collections.Order.get(id));
  }

  /** Cash cut for one day, straight off the date index. */
  dailyCashCut(date) {
    const orders = this.ordersOnDate(date);
    const byMethod = {};
    let total = 0;
    let realIncome = 0;
    let courtesy = 0;
    let counted = 0;
    for (const order of orders) {
      if (order.status === 'cancelada') continue;
      counted += 1;
      const amount = Number(order.total) || 0;
      const method = order.payment_method || 'sin_metodo';
      byMethod[method] = byMethod[method] || { count: 0, total: 0 };
      byMethod[method].count += 1;
      byMethod[method].total = Math.round((byMethod[method].total + amount) * 100) / 100;
      total = Math.round((total + amount) * 100) / 100;
      realIncome = Math.round((realIncome + (Number(order.real_income ?? amount) || 0)) * 100) / 100;
      courtesy = Math.round((courtesy + (Number(order.courtesy_value) || 0)) * 100) / 100;
    }
    let expenses = 0;
    for (const expense of this.state.collections.DayExpense.values()) {
      if (expense.expense_date === date) expenses = Math.round((expenses + (Number(expense.amount) || 0)) * 100) / 100;
    }
    return {
      date,
      orders: counted,
      byMethod,
      total,
      realIncome,
      courtesy,
      expenses,
      net: Math.round((realIncome - expenses) * 100) / 100,
    };
  }

  /** Inventory over the whole catalogue: units, value at cost, and what is below its minimum. */
  inventoryTotals() {
    let items = 0;
    let totalUnits = 0;
    let totalValue = 0;
    const lowStock = [];
    for (const row of this.state.collections.Inventory.values()) {
      const ingredient = this.state.collections.Ingredient.get(row.ingredient_id || row.id);
      const quantity = Number(row.quantity) || 0;
      items += 1;
      totalUnits += quantity;
      totalValue += quantity * (Number(ingredient?.cost_per_unit) || 0);
      if (ingredient && ingredient.min_stock !== undefined && quantity < Number(ingredient.min_stock)) {
        lowStock.push(row.id);
      }
    }
    return {
      items,
      totalUnits: Math.round(totalUnits * 1000) / 1000,
      totalValue: Math.round(totalValue * 100) / 100,
      lowStock: lowStock.length,
    };
  }

  verifyIndexes() {
    return this.indexes.verify(this.state);
  }

  digest() {
    return digest(this.state);
  }

  digestString() {
    return digestString(this.state);
  }

  get schemaVersion() {
    return this.state.schemaVersion;
  }

  logInfo() {
    return {
      generation: this.logGeneration,
      offset: this.logOffset,
      recordsReplayed: this.stats.recordsReplayed,
      discardedBytes: this.stats.discardedBytes,
      truncations: this.stats.truncations,
      schemaVersion: this.state.schemaVersion,
      lastRecoveryMs: this.stats.lastRecoveryMs,
    };
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    if (this.logHandle) {
      try {
        await this.logHandle.fsync();
      } catch {
        // A closed handle is fine; nothing to flush.
      }
      await this.logHandle.close();
      this.logHandle = null;
    }
  }
}

function lastWasReplayed(lastName, replayNames) {
  return Boolean(lastName) && replayNames.length > 0 && lastName === replayNames[replayNames.length - 1];
}

export async function openDatabase(options) {
  const db = new Database(options);
  await db._recover();
  return db;
}
