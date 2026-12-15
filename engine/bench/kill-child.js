// Writes into an existing database and gets killed mid-write, so the benchmark
// can measure how long the next open takes when the log has a torn tail.

import { FsSink, openDatabase } from '../src/index.js';
import { applyStep, buildWorkload } from '../support/workload.js';

const [dir, ordersArg = '300'] = process.argv.slice(2);
const orders = Number.parseInt(ordersArg, 10);

const armed = process.env.ENGINE_CRASH_POINT || '';
delete process.env.ENGINE_CRASH_POINT;

const db = await openDatabase({ sink: new FsSink(dir) });
const { steps } = buildWorkload({ orders, seed: 99991, orderPrefix: 'kill' });

if (armed) process.env.ENGINE_CRASH_POINT = armed;
for (const ops of steps) {
  await applyStep(db, ops);
}
await db.close();
