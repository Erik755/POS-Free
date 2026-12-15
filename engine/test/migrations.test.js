import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FsSink, MIGRATIONS, MemorySink, SCHEMA_VERSION, openDatabase } from '../src/index.js';
import { buildWorkload, runSteps } from '../support/workload.js';
import { removeDir, tempDir } from './helpers.js';

async function seeded(options = {}) {
  const db = await openDatabase({ sink: new MemorySink() });
  const { steps, ingredientList } = buildWorkload({ orders: options.orders ?? 12 });
  await runSteps(db, steps);
  return { db, steps, ingredientList };
}

test('there are three schema versions and two steps to walk between them', () => {
  assert.equal(SCHEMA_VERSION, 3);
  assert.deepEqual(MIGRATIONS.map((step) => [step.from, step.to]), [[1, 2], [2, 3]]);
});

test('migrating up adds the columns the cash cut needs', async () => {
  const { db } = await seeded();
  assert.equal(db.schemaVersion, 1);
  const before = db.get('Order', 'ord-000003');
  assert.equal(before.real_income, undefined);

  assert.equal(await db.migrate(2), 2);
  const card = db.all('Order').find((order) => order.payment_method === 'tarjeta');
  assert.equal(card.card_commission, Math.round(card.total * 0.035 * 100) / 100);
  assert.equal(card.real_income, Math.round((card.total - card.card_commission) * 100) / 100);
  const cash = db.all('Order').find((order) => order.payment_method === 'efectivo');
  assert.equal(cash.card_commission, 0);
  assert.equal(cash.real_income, cash.total);

  assert.equal(await db.migrate(), 3);
  assert.equal(db.schemaVersion, 3);
  for (const order of db.all('Order')) {
    assert.equal(order.cut_id, null);
    assert.equal(order.courtesy_value, 0);
  }
  await db.close();
});

test('migrating down restores the exact earlier state', async () => {
  const { db } = await seeded();
  const atVersion1 = db.digestString();
  await db.migrate(2);
  const atVersion2 = db.digestString();
  await db.migrate(3);

  await db.migrateDown(2);
  assert.equal(db.schemaVersion, 2);
  assert.equal(db.digestString(), atVersion2);

  await db.migrateDown(1);
  assert.equal(db.schemaVersion, 1);
  assert.equal(db.digestString(), atVersion1);

  await db.migrate();
  assert.equal(db.schemaVersion, 3);
  assert.notEqual(db.digestString(), atVersion1);
  await db.close();
});

test('the v3 step gives ingredients without an inventory row one, and the rollback removes exactly those', async () => {
  const db = await openDatabase({ sink: new MemorySink() });
  await db.commit((tx) => {
    tx.put('Ingredient', { id: 'ing-orphan', name: 'Sin fila', unit: 'g', current_stock: 250, min_stock: 50, cost_per_unit: 0.5 });
    tx.put('Ingredient', { id: 'ing-has-row', name: 'Con fila', unit: 'g', current_stock: 10, min_stock: 5, cost_per_unit: 1 });
    tx.put('Inventory', { id: 'ing-has-row', ingredient_id: 'ing-has-row', quantity: 7 });
  });
  const before = db.digestString();
  await db.migrate(3);
  assert.equal(db.get('Inventory', 'ing-orphan').quantity, 250);
  assert.equal(db.get('Inventory', 'ing-orphan').origin, 'migration-v3');
  assert.equal(db.get('Inventory', 'ing-has-row').quantity, 7);
  assert.equal(db.get('Inventory', 'ing-has-row').origin, undefined);

  await db.migrateDown(1);
  assert.equal(db.get('Inventory', 'ing-orphan'), undefined);
  assert.equal(db.get('Inventory', 'ing-has-row').quantity, 7);
  assert.equal(db.digestString(), before);
  await db.close();
});

test('each migration step is one log record and the version survives a reopen', async () => {
  const dir = tempDir();
  try {
    const db = await openDatabase({ sink: new FsSink(dir) });
    const { steps } = buildWorkload({ orders: 10 });
    await runSteps(db, steps);
    const logPath = path.join(dir, fs.readdirSync(dir).filter((n) => /^log-\d+\.log$/.test(n))[0]);
    const before = fs.statSync(logPath).size;
    await db.migrate();
    const after = fs.statSync(logPath).size;
    assert.equal(db.stats.migrations, 2);
    assert.ok(after > before);
    const digest = db.digestString();
    await db.close();

    const again = await openDatabase({ sink: new FsSink(dir) });
    assert.equal(again.schemaVersion, 3);
    assert.equal(again.digestString(), digest);
    await again.close();
  } finally {
    removeDir(dir);
  }
});

test('migrating twice is a no-op', async () => {
  const { db } = await seeded();
  await db.migrate();
  const digest = db.digestString();
  const migrations = db.stats.migrations;
  await db.migrate();
  assert.equal(db.stats.migrations, migrations);
  assert.equal(db.digestString(), digest);
  await db.close();
});

test('an unknown schema version is refused', async () => {
  const { db } = await seeded();
  await assert.rejects(() => db.migrate(9), /unknown schema version/);
  await assert.rejects(() => db.migrateDown(0), /invalid schema version/);
  await db.close();
});

test('a rollback works after the migration was already snapshotted', async () => {
  const { db } = await seeded();
  const atVersion1 = db.digestString();
  await db.migrate();
  await db.compact();
  await db.migrateDown(1);
  assert.equal(db.digestString(), atVersion1);
  await db.migrate();
  assert.equal(db.schemaVersion, 3);
  await db.close();
});
