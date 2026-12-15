// The fault-injection suite.
//
// A child process commits the deterministic workload and is killed with SIGKILL
// at one chosen write step. The parent then reopens the directory and asserts the
// recovered database equals a reference run that was never killed.
//
// What "equals" means per step is the point of the exercise:
//   - a step that happens before the commit is durable may leave the database at
//     the state before that transaction, or at the state after it, and nothing else;
//   - a step that happens after fsync returned must leave the database at the
//     state after the transaction: the caller may never hear the answer, but the
//     data is there;
//   - a step that tears a record must be detected and discarded, so the database
//     lands exactly one transaction back with the torn bytes gone.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CRASH_POINTS, FsSink, openDatabase } from '../src/index.js';
import { buildWorkload, runSteps } from '../support/workload.js';
import { inspect, referenceRun, removeDir, runChild, tempDir } from './helpers.js';

const ORDERS = 24;
const workload = buildWorkload({ orders: ORDERS });
const STEP_COUNT = workload.steps.length;

const COMMIT_POINTS = [
  'log.append.before',
  'log.append.partial',
  'log.append.after',
  'log.flush.before',
  'log.flush.after',
  'index.update',
];

const SNAPSHOT_POINTS = [
  'snapshot.write.before',
  'snapshot.write.partial',
  'snapshot.write.after',
  'snapshot.rotate.after',
  'compaction.newlog.after',
  'compaction.delete.after',
];

const MIGRATION_POINTS = ['migration.step.before', 'migration.step.after'];

let reference = null;

async function referenceOnce() {
  if (!reference) reference = await referenceRun(workload.steps);
  return reference;
}

let migrationReference = null;

async function migrationReferenceOnce() {
  if (migrationReference) return migrationReference;
  const dir = tempDir('engine-migref-');
  const db = await openDatabase({ sink: new FsSink(dir) });
  await runSteps(db, workload.steps);
  const at = { 1: db.digestString() };
  await db.migrate(2);
  at[2] = db.digestString();
  await db.migrate(3);
  at[3] = db.digestString();
  await db.close();
  removeDir(dir);
  migrationReference = at;
  return migrationReference;
}

/** Run one crash scenario and return the recovered view plus what the child did. */
async function crash({ mode, point, after }) {
  const dir = tempDir('engine-crash-');
  const traceDir = tempDir('engine-trace-');
  const child = runChild({ dir, mode, point, after, orders: ORDERS, traceDir });
  const recovered = await inspect(dir);
  removeDir(traceDir);
  return { dir, child, recovered };
}

function assertKilled(child, point, after) {
  assert.equal(child.signal, 'SIGKILL', `child should die from SIGKILL at ${point}\n${child.stderr || ''}`);
  const hits = child.reached.filter((name) => name === point).length;
  assert.equal(hits, after, `the harness should have reached ${point} exactly ${after} time(s)`);
}

for (const point of COMMIT_POINTS) {
  for (const after of [1, 13]) {
    test(`kill at ${point} during commit ${after}`, async () => {
      const { dir, child, recovered } = await crash({ mode: 'workload', point, after });
      try {
        assertKilled(child, point, after);
        assert.equal(child.markers, after - 1, 'the child should have reported only the commits before the kill');

        const { prefixes } = await referenceOnce();
        const before = prefixes[after - 1];
        const afterDigest = prefixes[after];

        assert.ok(
          recovered.digest === before || recovered.digest === afterDigest,
          `recovered state must be either the state before commit ${after} or after it`,
        );

        if (point === 'log.append.before') {
          assert.equal(recovered.digest, before, 'nothing was written, so the transaction must be absent');
        }
        if (point === 'log.append.partial') {
          assert.equal(recovered.digest, before, 'a torn record must be discarded, not half applied');
          assert.ok(recovered.info.discardedBytes > 0, 'the torn bytes must be reported');
        }
        if (point === 'log.flush.after' || point === 'index.update') {
          assert.equal(recovered.digest, afterDigest, 'a committed transaction must survive the kill');
        }

        assert.deepEqual(recovered.indexes, { ok: true, mismatches: [] });
        assert.equal(recovered.schemaVersion, 1);
      } finally {
        removeDir(dir);
      }
    });
  }
}

for (const point of SNAPSHOT_POINTS) {
  test(`kill at ${point} during compaction`, async () => {
    const { dir, child, recovered } = await crash({ mode: 'compact', point, after: 1 });
    try {
      assertKilled(child, point, 1);
      assert.equal(child.markers, STEP_COUNT, 'every commit before the compaction should have been reported');
      const { prefixes } = await referenceOnce();
      assert.equal(recovered.digest, prefixes[STEP_COUNT], 'compaction must never change the visible state');
      assert.deepEqual(recovered.indexes, { ok: true, mismatches: [] });

      // And the database still accepts writes and reopens cleanly afterwards.
      const db = await openDatabase({ sink: new FsSink(dir) });
      await db.commit((tx) => {
        tx.put('Order', {
          id: 'ord-after-crash',
          order_number: 9999,
          status: 'entregada',
          items: [{ product_id: 'prod-0000', quantity: 1 }],
          total: 20,
          payment_method: 'efectivo',
          sale_date: '2026-12-14',
        });
      });
      const digestAfterWrite = db.digestString();
      await db.close();
      const again = await inspect(dir);
      assert.equal(again.digest, digestAfterWrite);
      assert.deepEqual(again.indexes, { ok: true, mismatches: [] });
    } finally {
      removeDir(dir);
    }
  });
}

for (const point of MIGRATION_POINTS) {
  for (const after of [1, 2]) {
    test(`kill at ${point} during migration step ${after}`, async () => {
      const { dir, child, recovered } = await crash({ mode: 'migrate', point, after });
      try {
        assertKilled(child, point, after);
        const at = await migrationReferenceOnce();
        // Killed before the step's record: the step did not happen. Killed after
        // its fsync: the step is durable even though the caller never returned.
        const expectedVersion = point === 'migration.step.before' ? after : after + 1;
        assert.equal(recovered.schemaVersion, expectedVersion, 'the recorded schema version must match the data');
        assert.equal(recovered.digest, at[expectedVersion], `recovered state must be schema version ${expectedVersion}`);
        assert.deepEqual(recovered.indexes, { ok: true, mismatches: [] });

        // Resuming the migration from whatever landed reaches the same final state
        // as a run that was never killed.
        const db = await openDatabase({ sink: new FsSink(dir) });
        await db.migrate();
        assert.equal(db.schemaVersion, 3);
        assert.equal(db.digestString(), at[3], 'a resumed migration must land exactly where a clean run lands');
        await db.close();
      } finally {
        removeDir(dir);
      }
    });
  }
}

test('the suite covers every crash point the engine can raise', () => {
  const covered = new Set([...COMMIT_POINTS, ...SNAPSHOT_POINTS, ...MIGRATION_POINTS]);
  const missing = CRASH_POINTS.filter((point) => !covered.has(point));
  assert.deepEqual(missing, [], `uncovered crash points: ${missing.join(', ')}`);
});

test('a recovered database keeps writing at the right log offset', async () => {
  const dir = tempDir('engine-crash-');
  try {
    const first = runChild({ dir, mode: 'workload', point: 'log.append.partial', after: 7, orders: ORDERS, traceDir: tempDir('engine-trace-') });
    assertKilled(first, 'log.append.partial', 7);

    const db = await openDatabase({ sink: new FsSink(dir) });
    const { prefixes } = await referenceOnce();
    assert.equal(db.digestString(), prefixes[6]);
    // Append the rest of the workload on top of the recovered database.
    for (let i = 6; i < workload.steps.length; i += 1) {
      const ops = workload.steps[i];
      await db.commit((tx) => {
        for (const op of ops) tx.put(op.c, op.doc);
      });
    }
    assert.equal(db.digestString(), prefixes[STEP_COUNT], 'the replayed log plus the new commits must equal the clean run');
    await db.close();
    const again = await inspect(dir);
    assert.equal(again.digest, prefixes[STEP_COUNT]);
  } finally {
    removeDir(dir);
  }
});

test('recovery reports what it discarded and keeps the log append-only afterwards', async () => {
  const dir = tempDir('engine-crash-');
  try {
    const child = runChild({ dir, mode: 'workload', point: 'log.append.partial', after: 5, orders: ORDERS, traceDir: tempDir('engine-trace-') });
    assertKilled(child, 'log.append.partial', 5);
    const db = await openDatabase({ sink: new FsSink(dir) });
    const info = db.logInfo();
    assert.equal(info.truncations, 1);
    assert.ok(info.discardedBytes > 0);
    const logName = fs.readdirSync(dir).filter((name) => /^log-\d+\.log$/.test(name))[0];
    const sizeAfterRecovery = fs.statSync(path.join(dir, logName)).size;
    await db.commit((tx) => tx.put('Product', { id: 'prod-extra', name: 'Extra', price: 10 }));
    await db.close();
    assert.ok(fs.statSync(path.join(dir, logName)).size > sizeAfterRecovery);
  } finally {
    removeDir(dir);
  }
});
