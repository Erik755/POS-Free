// Child process for the fault-injection suite.
//
// usage: node test/crash-child.js <dir> <mode> [orders]
//   mode: workload  commit every step, crash wherever the env points
//         compact   commit every step, then compact, crashing inside compaction
//         migrate   commit every step, then migrate to the newest schema
//
// The crash point is armed only after the database is open, so the harness can
// aim at a specific write step instead of the record that creates the database.
// Progress markers are written with a synchronous write so a SIGKILL cannot
// swallow the ones that already happened.

import fs from 'node:fs';
import { FsSink, openDatabase } from '../src/index.js';
import { applyStep, buildWorkload } from '../support/workload.js';

const [dir, mode = 'workload', ordersArg = '24'] = process.argv.slice(2);
const orders = Number.parseInt(ordersArg, 10);

const armed = {
  point: process.env.ENGINE_CRASH_POINT || '',
  after: process.env.ENGINE_CRASH_AFTER || '',
  log: process.env.ENGINE_CRASH_LOG || '',
};

function disarm() {
  delete process.env.ENGINE_CRASH_POINT;
  delete process.env.ENGINE_CRASH_AFTER;
}

function arm() {
  if (armed.point) process.env.ENGINE_CRASH_POINT = armed.point;
  if (armed.after) process.env.ENGINE_CRASH_AFTER = armed.after;
  if (armed.log) process.env.ENGINE_CRASH_LOG = armed.log;
}

function marker(line) {
  fs.writeSync(1, `${line}\n`);
}

disarm();
const db = await openDatabase({ sink: new FsSink(dir) });
const { steps } = buildWorkload({ orders });

arm();
for (let i = 0; i < steps.length; i += 1) {
  await applyStep(db, steps[i]);
  marker(`COMMITTED ${i + 1}`);
}

if (mode === 'compact') {
  await db.compact();
  marker('COMPACTED');
} else if (mode === 'migrate') {
  await db.migrate();
  marker(`MIGRATED ${db.schemaVersion}`);
}

await db.close();
marker('DONE');
