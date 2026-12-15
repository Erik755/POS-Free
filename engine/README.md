# engine

A crash-safe embedded storage engine for POS-Free.

This package is its own storage engine, written from scratch in plain JavaScript
with no dependencies. It is not a wrapper around `localStorage`, and it is not a
module that sits on top of IndexedDB. The engine owns the log format, the
checksums, the commit path, the recovery procedure, the snapshots, the secondary
indexes and the schema migrations.

The byte sink is the one thing that is pluggable. A sink is only where bytes
land: the filesystem in Node, IndexedDB in the browser. Swapping the sink changes
where the bytes live and nothing about what the database means, because the
semantics come from the log, not from the store underneath it.

```js
import { openDatabase, FsSink } from '@pos-free/engine';

const db = await openDatabase({ sink: new FsSink('./data') });

await db.commit((tx) => {
  tx.put('Order', { id: 'ord-1', total: 65, payment_method: 'efectivo', sale_date: '2026-12-14', items: [] });
  tx.put('Inventory', { id: 'ing-pan', ingredient_id: 'ing-pan', quantity: 38 });
});

db.dailyCashCut('2026-12-14');
await db.close();
```

## What is in the box

| Piece | Where | What it does |
| --- | --- | --- |
| Write-ahead log | `src/record.js`, `src/database.js` | Append-only. Every record is framed with its length and a CRC-32 of its payload. |
| Commit path | `Database.commit` | One transaction is one record. The record is written, fsynced, and only then applied to memory. |
| Snapshots and compaction | `Database.compact` | Full state image written to a temp file, fsynced, renamed into place, then the log rotates to a new generation. |
| Secondary indexes | `src/indexes.js` | By product id, by sale date, by cash cut. Derived state, rebuilt from the log on every open. |
| Migrations | `src/migrations.js` | Three schema versions, each step with a working `down`. One log record per step. |
| Recovery | `Database._recover` | Replays the log from the snapshot, stops at the first incomplete or bad-checksum record, truncates it away, rebuilds the indexes. |
| Byte sinks | `src/sink/fs.js`, `src/sink/memory.js`, `src/sink/indexeddb.js` | Filesystem, in-memory, IndexedDB. |

## What the engine guarantees after a hard close

A hard close is `SIGKILL` or a power cut: no `finally` block runs, nothing is
flushed on the way out, only what already reached the operating system survives.

1. **A transaction that returned survives.** If `commit()` resolved, the record is
   on the medium and the next open replays it. The caller hearing about it and the
   data being there are the same event.
2. **A transaction that did not return may be absent, never half applied.** A
   transaction is one record. A record is either complete and checksummed, or it is
   discarded in full. There is no state in between, so there is no partial order,
   no order counted twice and no inventory moved without its order.
3. **A torn or corrupted tail is discarded, not trusted.** Replay stops at the
   first record that is short or fails its CRC-32, and the log is truncated back to
   the end of the last valid record. The number of discarded bytes is reported in
   `db.logInfo().discardedBytes`.
4. **Secondary indexes are never authoritative.** They are rebuilt from the
   records on every open. A process killed while updating them loses nothing,
   because the next open recomputes them from the log and the snapshot.
5. **Compaction never changes the visible state.** The snapshot is written to a
   temporary file and renamed into place, which is atomic, so the snapshot is
   either the old one or the new one and never a partial file. The old log is only
   deleted after the new snapshot has been read back and verified.
6. **A damaged snapshot fails loudly.** If the snapshot file no longer passes its
   checksum and the log alone cannot rebuild the state, `openDatabase` throws. It
   never hands back an empty database and calls that recovery.
7. **Migrations are all or nothing, and reversible.** Each step is one record, so
   a kill in the middle of a migration leaves the database at the previous version
   with its data intact, and the next `migrate()` continues from there.
   `migrateDown(n)` applies the inverses through the same log and restores the
   exact earlier state, field for field.

## Log format

```
log file    8 bytes magic "POSLOG01" | u32 LE format version
each record u32 LE payload length | u32 LE CRC-32 of payload | payload (UTF-8 JSON)
```

A record's payload is one of:

- `{ t: 'init', version }` written once, when the database is created
- `{ t: 'tx', seq, at, ops }` one committed transaction
- `{ t: 'migrate', id, from, to, direction, ops }` one schema step, up or down

Operations are stored already resolved (`{op:'put', c:'Order', id, doc}`), not as
intentions to be recomputed. That is what makes replay deterministic and
independent of the code that produced the record.

Snapshot and index-cache files use the same header plus a single framed record, so
one checksum covers the whole image.

## Failure points that are injected and tested

`src/crashpoints.js` is a deterministic fault injector. Each call site kills the
process with `SIGKILL` when the environment names it:

| Crash point | Where it fires |
| --- | --- |
| `log.append.before` | before the first byte of a record is written |
| `log.append.partial` | after half a record is written, leaving a torn frame |
| `log.append.after` | after the whole record is written, before fsync |
| `log.flush.before` | immediately before fsync |
| `log.flush.after` | immediately after fsync returns, before the caller is answered |
| `index.update` | after the commit is durable, while the indexes are being updated |
| `snapshot.write.before` | before the snapshot temp file is written |
| `snapshot.write.partial` | after half the snapshot is written |
| `snapshot.write.after` | after the snapshot is written and fsynced, before the rename |
| `snapshot.rotate.after` | after the snapshot is renamed into place |
| `compaction.newlog.after` | after the new log generation exists |
| `compaction.delete.after` | after the old log generation is removed |
| `migration.step.before` | before a migration step's record |
| `migration.step.after` | after a migration step's record is durable and applied |

`test/crash.test.js` runs every one of them in a child process, then reopens the
database in the parent and compares it against a reference run that was never
killed:

- a kill at `log.append.before` must leave the transaction absent;
- a kill at `log.append.partial` must leave it absent and report discarded bytes;
- a kill at `log.flush.after` or `index.update` must leave it present, because the
  commit was durable even though the caller never got an answer;
- every snapshot and compaction point must leave the state unchanged;
- a kill during a migration must leave the previous version, and resuming the
  migration must land exactly where a clean run lands.

Each scenario also checks that the recovered indexes match the recovered data, and
the suite fails if a crash point exists that no test covers.

## Running the tests

The suite is plain `node:test`. It needs no installs, which matters because
`npm install` cannot run on the desktop where this is reviewed:

```bash
cd engine
npm test                    # node --test test/*.test.js
node --test test/crash.test.js   # the fault-injection suite alone
```

68 tests: 11 on the framing and checksums, 24 on the database, 8 on migrations,
25 on crash recovery.

`vitest` is declared in `devDependencies` because the review asks for it.
`npm run test:vitest` runs `test/vitest/engine.spec.js` when vitest is installed.
The node:test suite above is the authoritative one and does not depend on it.

`node_modules` is not in the repository, and `npm install` cannot run on the
desktop, so if a run needs vitest, `node_modules` has to be uploaded with the
package.

## Running the benchmark

```bash
cd engine
npm run bench               # node bench/bench.js
```

It seeds 50,000 orders and 2,000 products into a temporary directory, then measures
commit latency, an indexed lookup, the daily cash cut, the inventory query over the
whole catalogue, migration time, and recovery three ways: from the full log, from a
snapshot, and after a child process was killed in the middle of a write.

### Measured numbers

One run, Node v22.24.0, Linux 7.3.4 x64, Intel Xeon 6975P-C, ext4, one fsync per
commit:

| Measurement | Target | Measured |
| --- | --- | --- |
| Committed order | under 10 ms | p95 0.202 ms, mean 0.139 ms, max 9.2 ms over 2,000 commits |
| Indexed lookup | under 5 ms | p95 1.20 ms (by date over 16,667 orders), p95 0.016 ms (by product id) |
| Daily cash cut | under 100 ms | p95 7.6 ms over 16,667 orders, max 12.3 ms |
| Inventory query | under 100 ms | p95 0.79 ms over 2,000 ingredient rows |
| Recovery from the snapshot | under 500 ms | slowest of 5 runs 339 ms, mean 219 ms |
| Recovery after a kill | under 500 ms | slowest of 5 runs 300 ms, mean 170 ms, 245 torn bytes discarded |
| Recovery from the full log, no snapshot | under 500 ms | slowest of 5 runs 385 ms, mean 351 ms |
| Migration 1 to 3 over 50,136 orders | not targeted | 411 ms |

Where it does not comfortably meet the bar: **recovery from the full log with no
snapshot**. That case replays 2,106 records and 22.7 MB with nothing to start from,
and its slowest run has been as high as 511 ms, so it crosses the 500 ms line on a
bad run. The snapshot path, which is what normal operation uses once compaction has
run at least once, stays around 300 ms at worst.

The full 50,000 order log is 22.7 MB and the snapshot is 15.0 MB. The number for
commit latency depends on the storage: this machine fsyncs in about 0.1 ms, and a
slower disk will show a larger number for the same code.

## Limits

- One writer. Commits are serialised; a second concurrent `commit()` on the same
  instance throws instead of interleaving.
- An I/O error during commit stops the instance. It refuses further commits rather
  than writing behind a half written record, and the next open recovers from what
  did reach the medium.
- No multi-process locking. Two processes opening the same directory at the same
  time will corrupt it. The app opens one instance.
- Recovery cost grows with the log, so compaction is not optional at volume. Call
  `compact()` on an interval, or pass `compactEvery: n` to `openDatabase`.
- The snapshot is the base of the database. If the snapshot file is lost to disk
  damage and its log generation is gone, the data is gone. The engine says so
  instead of pretending otherwise.
- The IndexedDB sink is a thin adapter over the same interface as the filesystem
  sink, and the engine awaits every handle operation, so a commit only resolves
  after the sink's write completes. The Node suite covers the filesystem and
  in-memory sinks plus an asynchronous-sink shape and a quota failure; the real
  browser path is not exercised by `node --test`.
- In the browser each log file is one IndexedDB value, so appending rewrites the
  current log generation. Compaction bounds that cost: compacting every few
  hundred commits keeps an append rewriting at most a few hundred records.
- A migration's `down` restores exactly the state it replaced for the fields it
  owns. If a later transaction writes one of those fields, the rollback removes it,
  the same as any schema rollback.

## Layout

```
engine/
  package.json          no runtime dependencies; vitest in devDependencies
  src/
    crc32.js            CRC-32, table driven
    record.js           framing, checksums, blob files, log scanning
    crashpoints.js      deterministic SIGKILL injection at every write step
    state.js            collections, operations, canonical digest
    indexes.js          by product, by date, by cash cut; rebuild and verify
    migrations.js       schema versions 1 to 3, each with up and down
    database.js         open, replay, commit, snapshot, compaction, migrate
    sink/fs.js          filesystem byte sink
    sink/memory.js      in-memory byte sink
    sink/indexeddb.js   IndexedDB byte sink for the browser
  test/                 node:test suite, including the fault injector
  bench/                the benchmark and the child it kills
  support/workload.js   the deterministic workload both of them share
```
