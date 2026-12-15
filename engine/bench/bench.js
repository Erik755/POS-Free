// Measured numbers for the storage engine, on the machine that runs it.
//
// Seeds 50,000 orders and 2,000 products, measures commit latency, an indexed
// lookup, the daily cash cut, the inventory query over the whole catalogue, and
// recovery three ways: from the full log, from a snapshot, and after a process
// was killed in the middle of a write.
//
// Nothing here is estimated. If a number misses its target the table says MISS
// and prints the number it got.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { FsSink, openDatabase } from '../src/index.js';
import { applyStep, batch, buildWorkload } from '../support/workload.js';

const ORDERS = 50_000;
const MEASURED_COMMITS = 2_000;
const PRODUCTS = 2_000;
const INGREDIENTS = 2_000;
const SEED_BATCH = 500;

const TARGETS = {
  commitMs: 10,
  lookupMs: 5,
  queryMs: 100,
  recoveryMs: 500,
};

const here = path.dirname(fileURLToPath(import.meta.url));
const killChild = path.join(here, 'kill-child.js');

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))));
  return sorted[index];
}

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((total, value) => total + value, 0);
  return {
    n: sorted.length,
    mean: sum / sorted.length,
    min: sorted[0],
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    max: sorted[sorted.length - 1],
  };
}

function ms(nanos) {
  return Number(nanos) / 1e6;
}

function now() {
  return process.hrtime.bigint();
}

function dirSize(dir) {
  let total = 0;
  for (const name of fs.readdirSync(dir)) total += fs.statSync(path.join(dir, name)).size;
  return total;
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-bench-'));

console.log('POS-Free storage engine benchmark');
console.log('=================================');
console.log(`node            ${process.version}`);
console.log(`platform        ${os.platform()} ${os.release()} (${process.arch})`);
console.log(`cpu             ${os.cpus()[0]?.model?.trim()} x${os.cpus().length}`);
console.log(`data directory  ${dir}`);
console.log('fsync           synchronous, one per commit');
console.log('');

const seedStarted = now();
const workload = buildWorkload({
  orders: ORDERS - MEASURED_COMMITS,
  products: PRODUCTS,
  ingredients: INGREDIENTS,
  orderPrefix: 'ord',
});
const builtIn = ms(now() - seedStarted);

const db = await openDatabase({ sink: new FsSink(dir) });
const seedWork = now();
const batches = batch(workload.steps, SEED_BATCH);
for (const ops of batches) await applyStep(db, ops);
const seedMs = ms(now() - seedWork);
console.log(`seeded          ${db.count('Order').toLocaleString('en-US')} orders, ${db.count('Product').toLocaleString('en-US')} products, ${db.count('Ingredient').toLocaleString('en-US')} ingredients`);
console.log(`                ${batches.length} batched commits, ${seedMs.toFixed(0)} ms (workload built in ${builtIn.toFixed(0)} ms)`);
console.log('');

const measured = buildWorkload({
  orders: MEASURED_COMMITS,
  products: PRODUCTS,
  ingredients: INGREDIENTS,
  seed: 424242,
  orderPrefix: 'live',
}).steps.filter((ops) => ops.some((op) => op.c === 'Order'));

const commitSamples = [];
const commitWallStart = now();
for (const ops of measured) {
  const started = now();
  await applyStep(db, ops);
  commitSamples.push(ms(now() - started));
}
const commitWall = ms(now() - commitWallStart);
const commit = stats(commitSamples);
console.log(`commit latency  ${commit.n.toLocaleString('en-US')} single-order commits with fsync`);
console.log(`                mean ${commit.mean.toFixed(3)} ms | p50 ${commit.p50.toFixed(3)} ms | p95 ${commit.p95.toFixed(3)} ms | max ${commit.max.toFixed(3)} ms | wall ${commitWall.toFixed(0)} ms`);
console.log(`                orders in the database now: ${db.count('Order').toLocaleString('en-US')}`);
console.log('');

const productIds = db.all('Product').map((product) => product.id);
const dates = ['2026-12-12', '2026-12-13', '2026-12-14'];
const lookupSamples = [];
let lookupHits = 0;
for (let i = 0; i < 1000; i += 1) {
  const productId = productIds[(i * 7919) % productIds.length];
  const started = now();
  const orders = db.ordersForProduct(productId);
  lookupSamples.push(ms(now() - started));
  lookupHits += orders.length;
}
const lookupByProduct = stats(lookupSamples);

const dateSamples = [];
for (let i = 0; i < 1000; i += 1) {
  const date = dates[i % dates.length];
  const started = now();
  const orders = db.ordersOnDate(date);
  dateSamples.push(ms(now() - started));
  lookupHits += orders.length;
}
const lookupByDate = stats(dateSamples);
const lookup = {
  mean: (lookupByProduct.mean + lookupByDate.mean) / 2,
  p50: Math.max(lookupByProduct.p50, lookupByDate.p50),
  p95: Math.max(lookupByProduct.p95, lookupByDate.p95),
  max: Math.max(lookupByProduct.max, lookupByDate.max),
  n: lookupByProduct.n + lookupByDate.n,
};
console.log(`indexed lookup  ${lookup.n.toLocaleString('en-US')} lookups by product id and by date`);
console.log(`                by product: mean ${lookupByProduct.mean.toFixed(4)} ms | p95 ${lookupByProduct.p95.toFixed(4)} ms | max ${lookupByProduct.max.toFixed(4)} ms`);
console.log(`                by date:    mean ${lookupByDate.mean.toFixed(4)} ms | p95 ${lookupByDate.p95.toFixed(4)} ms | max ${lookupByDate.max.toFixed(4)} ms`);
console.log(`                ${lookupHits.toLocaleString('en-US')} order documents returned in total`);
console.log('');

const cutSamples = [];
let lastCut = null;
for (let i = 0; i < 60; i += 1) {
  const started = now();
  lastCut = db.dailyCashCut(dates[i % dates.length]);
  cutSamples.push(ms(now() - started));
}
const cashCut = stats(cutSamples);

const inventorySamples = [];
let lastInventory = null;
for (let i = 0; i < 60; i += 1) {
  const started = now();
  lastInventory = db.inventoryTotals();
  inventorySamples.push(ms(now() - started));
}
const inventory = stats(inventorySamples);
console.log(`daily cash cut  ${cashCut.n} runs over ${lastCut.orders.toLocaleString('en-US')} orders on ${lastCut.date}`);
console.log(`                mean ${cashCut.mean.toFixed(3)} ms | p50 ${cashCut.p50.toFixed(3)} ms | p95 ${cashCut.p95.toFixed(3)} ms | max ${cashCut.max.toFixed(3)} ms`);
console.log(`                last result: total ${lastCut.total}, real income ${lastCut.realIncome}, ${lastCut.orders} orders`);
console.log(`                (seeded orders are schema v1, so real income equals the total until the v2 migration adds card commission)`);
console.log(`inventory query ${inventory.n} runs over ${lastInventory.items.toLocaleString('en-US')} ingredient rows`);
console.log(`                mean ${inventory.mean.toFixed(3)} ms | p50 ${inventory.p50.toFixed(3)} ms | p95 ${inventory.p95.toFixed(3)} ms | max ${inventory.max.toFixed(3)} ms`);
console.log(`                last result: ${lastInventory.totalUnits.toLocaleString('en-US')} units, value ${lastInventory.totalValue}, ${lastInventory.lowStock} below minimum`);
console.log('');

const indexCheck = db.verifyIndexes();
const digestBeforeRecovery = db.digestString();
const logFiles = fs.readdirSync(dir).filter((name) => /^log-\d+\.log$/.test(name)).sort();
const fullLogBytes = logFiles.reduce((total, name) => total + fs.statSync(path.join(dir, name)).size, 0);
await db.close();

const fullLogOpen = [];
let reopened = null;
for (let i = 0; i < 5; i += 1) {
  const started = now();
  reopened = await openDatabase({ sink: new FsSink(dir) });
  fullLogOpen.push(ms(now() - started));
  await reopened.close();
}
const recoveryFullLog = stats(fullLogOpen);
const replayedRecords = reopened.logInfo().recordsReplayed;
console.log('recovery        reopening with the whole log, no snapshot');
console.log(`                ${replayedRecords} records replayed from ${(fullLogBytes / 1024 / 1024).toFixed(1)} MB`);
console.log(`                runs ${fullLogOpen.map((value) => value.toFixed(0)).join(' / ')} ms | mean ${recoveryFullLog.mean.toFixed(1)} ms | max ${recoveryFullLog.max.toFixed(1)} ms`);
console.log('');

const compactDb = await openDatabase({ sink: new FsSink(dir) });
const compactStarted = now();
const compaction = await compactDb.compact();
const compactMs = ms(now() - compactStarted);
const digestAfterCompaction = compactDb.digestString();
await compactDb.close();

const snapshotOpen = [];
for (let i = 0; i < 5; i += 1) {
  const started = now();
  const dbSnapshot = await openDatabase({ sink: new FsSink(dir) });
  snapshotOpen.push(ms(now() - started));
  await dbSnapshot.close();
}
const recoverySnapshot = stats(snapshotOpen);
console.log(`compaction      ${compaction.snapshotBytes.toLocaleString('en-US')} byte snapshot, ${compactMs.toFixed(0)} ms`);
console.log(`                state identical after compaction: ${digestAfterCompaction === digestBeforeRecovery}`);
console.log('recovery        reopening from the snapshot');
console.log(`                runs ${snapshotOpen.map((value) => value.toFixed(0)).join(' / ')} ms | mean ${recoverySnapshot.mean.toFixed(1)} ms | max ${recoverySnapshot.max.toFixed(1)} ms`);
console.log('');

const killTrace = path.join(dir, 'crash-points.log');
const killed = spawnSync(process.execPath, [killChild, dir, '300'], {
  env: {
    ...process.env,
    ENGINE_CRASH_POINT: 'log.append.partial',
    ENGINE_CRASH_AFTER: '150',
    ENGINE_CRASH_LOG: killTrace,
  },
  encoding: 'utf8',
});
const killSignal = killed.signal;
const afterKillOpen = [];
let killedInfo = null;
for (let i = 0; i < 5; i += 1) {
  const started = now();
  const dbKilled = await openDatabase({ sink: new FsSink(dir) });
  afterKillOpen.push(ms(now() - started));
  // Only the first open has a torn tail to deal with; later opens have nothing
  // left to discard, so the first report is the one that matters.
  if (i === 0) killedInfo = dbKilled.logInfo();
  await dbKilled.close();
}
const recoveryAfterKill = stats(afterKillOpen);
console.log(`kill            child killed with ${killSignal} mid-write, torn tail left in the log`);
console.log('recovery        reopening after the kill');
console.log(`                discarded ${killedInfo.discardedBytes} torn bytes in ${killedInfo.truncations} truncation(s)`);
console.log(`                runs ${afterKillOpen.map((value) => value.toFixed(0)).join(' / ')} ms | mean ${recoveryAfterKill.mean.toFixed(1)} ms | max ${recoveryAfterKill.max.toFixed(1)} ms`);
console.log('');

// ----------------------------------------------------------- migrations
const migrationDb = await openDatabase({ sink: new FsSink(dir) });
const migrationStarted = now();
await migrationDb.migrate();
const migrationMs = ms(now() - migrationStarted);
const migrationIndexes = migrationDb.verifyIndexes();
const migratedOrders = migrationDb.count('Order');
await migrationDb.close();
console.log(`migrations      ${migratedOrders.toLocaleString('en-US')} orders through schema 1 -> 3 in ${migrationMs.toFixed(0)} ms, indexes consistent: ${migrationIndexes.ok}`);
console.log('');

const finalCheck = await openDatabase({ sink: new FsSink(dir) });
const finalIndexes = finalCheck.verifyIndexes();
const finalOrders = finalCheck.count('Order');
await finalCheck.close();

const rows = [
  { target: 'a committed order under 10 ms', measured: commit.p95, limit: TARGETS.commitMs, basis: 'p95 of single-order commits' },
  { target: 'an indexed lookup under 5 ms', measured: lookup.p95, limit: TARGETS.lookupMs, basis: 'p95 of by-product and by-date lookups' },
  { target: 'the daily cash cut under 100 ms', measured: cashCut.p95, limit: TARGETS.queryMs, basis: 'p95' },
  { target: 'the inventory query under 100 ms', measured: inventory.p95, limit: TARGETS.queryMs, basis: 'p95' },
  { target: 'recovery from the snapshot under 500 ms', measured: recoverySnapshot.max, limit: TARGETS.recoveryMs, basis: 'slowest of 5 runs' },
  { target: 'recovery after a kill under 500 ms', measured: recoveryAfterKill.max, limit: TARGETS.recoveryMs, basis: 'slowest of 5 runs' },
  { target: 'recovery from the full log under 500 ms', measured: recoveryFullLog.max, limit: TARGETS.recoveryMs, basis: 'slowest of 5 runs, no snapshot' },
];

if (killedInfo.discardedBytes === 0) {
  console.log('WARNING: the kill left no torn bytes, so the torn-tail path was not exercised in this run');
  console.log('');
}

console.log('targets');
console.log('-------');
for (const row of rows) {
  const verdict = row.measured <= row.limit ? 'PASS' : 'MISS';
  console.log(`${verdict}  ${row.target.padEnd(44)} ${row.measured.toFixed(3).padStart(10)} ms  (${row.basis})`);
}
console.log('');
console.log(`final state     ${finalOrders.toLocaleString('en-US')} orders, indexes consistent: ${finalIndexes.ok}, directory ${(dirSize(dir) / 1024 / 1024).toFixed(1)} MB`);
console.log(`indexes         ${JSON.stringify(finalIndexes)}`);
console.log(`log generation  ${killedInfo.generation}`);

fs.rmSync(dir, { recursive: true, force: true });
