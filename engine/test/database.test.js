import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FsSink, MemorySink, openDatabase } from '../src/index.js';
import { buildWorkload, runSteps } from '../support/workload.js';
import { inspect, removeDir, tempDir } from './helpers.js';

function logFiles(dir) {
  return fs.readdirSync(dir).filter((name) => /^log-\d+\.log$/.test(name)).sort();
}

function activeLog(dir) {
  const files = logFiles(dir);
  return path.join(dir, files[files.length - 1]);
}

test('a fresh database records schema version 1 and keeps it across a reopen', async () => {
  const dir = tempDir();
  try {
    const db = await openDatabase({ sink: new FsSink(dir) });
    assert.equal(db.schemaVersion, 1);
    assert.equal(db.count('Order'), 0);
    await db.close();

    const again = await openDatabase({ sink: new FsSink(dir) });
    assert.equal(again.schemaVersion, 1);
    await again.close();
  } finally {
    removeDir(dir);
  }
});

test('a committed transaction survives close and reopen', async () => {
  const dir = tempDir();
  try {
    const db = await openDatabase({ sink: new FsSink(dir) });
    const { steps } = buildWorkload({ orders: 6 });
    await runSteps(db, steps);
    const before = db.digestString();
    const orders = db.count('Order');
    await db.close();

    const again = await openDatabase({ sink: new FsSink(dir) });
    assert.equal(again.count('Order'), orders);
    assert.equal(again.digestString(), before);
    assert.ok(again.logInfo().recordsReplayed > 0);
    await again.close();
  } finally {
    removeDir(dir);
  }
});

test('a rolled back transaction writes nothing', async () => {
  const dir = tempDir();
  try {
    const db = await openDatabase({ sink: new FsSink(dir) });
    const before = db.digestString();
    const sizeBefore = fs.statSync(activeLog(dir)).size;
    const result = await db.commit((tx) => {
      tx.put('Order', { id: 'never', total: 1 });
      tx.rollback();
    });
    assert.equal(result.committed, false);
    assert.equal(db.digestString(), before);
    assert.equal(fs.statSync(activeLog(dir)).size, sizeBefore);
    assert.equal(db.count('Order'), 0);
    await db.close();
  } finally {
    removeDir(dir);
  }
});

test('a transaction reads its own writes before they are committed', async () => {
  const db = await openDatabase({ sink: new MemorySink() });
  await db.commit((tx) => {
    tx.put('Product', { id: 'p1', name: 'Café', price: 35 });
  });
  await db.commit((tx) => {
    assert.equal(tx.get('Product', 'p1').name, 'Café');
    tx.put('Product', { id: 'p1', name: 'Café grande', price: 45 });
    assert.equal(tx.get('Product', 'p1').name, 'Café grande');
  });
  assert.equal(db.get('Product', 'p1').price, 45);
  await db.close();
});

test('put stores a copy, so later mutation of the caller object does not leak in', async () => {
  const db = await openDatabase({ sink: new MemorySink() });
  const product = { id: 'p1', name: 'Café', price: 35 };
  await db.commit((tx) => tx.put('Product', product));
  product.price = 999;
  assert.equal(db.get('Product', 'p1').price, 35);
  await db.close();
});

test('delete removes the document and its index entries', async () => {
  const db = await openDatabase({ sink: new MemorySink() });
  await db.commit((tx) => {
    tx.put('Order', {
      id: 'o1',
      status: 'entregada',
      items: [{ product_id: 'p1', quantity: 1 }],
      total: 35,
      payment_method: 'efectivo',
      sale_date: '2026-12-14',
    });
  });
  assert.equal(db.ordersForProduct('p1').length, 1);
  assert.equal(db.ordersOnDate('2026-12-14').length, 1);
  await db.commit((tx) => tx.delete('Order', 'o1'));
  assert.equal(db.count('Order'), 0);
  assert.equal(db.ordersForProduct('p1').length, 0);
  assert.equal(db.ordersOnDate('2026-12-14').length, 0);
  assert.deepEqual(db.verifyIndexes(), { ok: true, mismatches: [] });
  await db.close();
});

test('secondary indexes are rebuilt from the log on recovery', async () => {
  const dir = tempDir();
  try {
    const db = await openDatabase({ sink: new FsSink(dir) });
    const { steps, productList } = buildWorkload({ orders: 30 });
    await runSteps(db, steps);
    const expectedProduct = db.ordersForProduct(productList[1].id).map((order) => order.id).sort();
    const expectedDate = db.ordersOnDate('2026-12-13').map((order) => order.id).sort();
    await db.close();

    const again = await openDatabase({ sink: new FsSink(dir) });
    assert.deepEqual(again.verifyIndexes(), { ok: true, mismatches: [] });
    assert.deepEqual(again.ordersForProduct(productList[1].id).map((order) => order.id).sort(), expectedProduct);
    assert.deepEqual(again.ordersOnDate('2026-12-13').map((order) => order.id).sort(), expectedDate);
    await again.close();
  } finally {
    removeDir(dir);
  }
});

test('the cash cut agrees with a brute force scan of the same orders', async () => {
  const db = await openDatabase({ sink: new MemorySink() });
  const { steps, productList } = buildWorkload({ orders: 40 });
  await runSteps(db, steps);
  await db.commit((tx) => {
    tx.put('Order', {
      id: 'ord-cancelled',
      status: 'cancelada',
      items: [{ product_id: productList[0].id, quantity: 1 }],
      total: 999,
      payment_method: 'efectivo',
      sale_date: '2026-12-13',
    });
    tx.put('DayExpense', { id: 'exp-1', amount: 50, expense_date: '2026-12-13' });
  });

  for (const date of ['2026-12-12', '2026-12-13', '2026-12-14']) {
    const cut = db.dailyCashCut(date);
    const scanned = db.all('Order').filter((order) => order.sale_date === date && order.status !== 'cancelada');
    const total = scanned.reduce((sum, order) => sum + order.total, 0);
    assert.equal(cut.orders, scanned.length, `order count for ${date}`);
    assert.equal(cut.total, Math.round(total * 100) / 100, `total for ${date}`);
    const cardTotal = scanned
      .filter((order) => order.payment_method === 'tarjeta')
      .reduce((sum, order) => sum + order.total, 0);
    assert.equal(cut.byMethod.tarjeta?.total ?? 0, Math.round(cardTotal * 100) / 100, `card total for ${date}`);
  }

  const cut = db.dailyCashCut('2026-12-13');
  const scannedExpenses = db
    .all('DayExpense')
    .filter((expense) => expense.expense_date === '2026-12-13')
    .reduce((sum, expense) => sum + expense.amount, 0);
  assert.ok(scannedExpenses >= 50);
  assert.equal(cut.expenses, Math.round(scannedExpenses * 100) / 100);
  assert.equal(cut.net, Math.round((cut.realIncome - scannedExpenses) * 100) / 100);
  await db.close();
});

test('inventory totals cover every ingredient row', async () => {
  const db = await openDatabase({ sink: new MemorySink() });
  const { steps, ingredientList } = buildWorkload({ orders: 20 });
  await runSteps(db, steps);
  const totals = db.inventoryTotals();
  assert.equal(totals.items, ingredientList.length);
  let expectedUnits = 0;
  let expectedValue = 0;
  for (const row of db.all('Inventory')) {
    const ingredient = db.get('Ingredient', row.ingredient_id);
    expectedUnits += row.quantity;
    expectedValue += row.quantity * ingredient.cost_per_unit;
  }
  assert.equal(totals.totalUnits, Math.round(expectedUnits * 1000) / 1000);
  assert.equal(totals.totalValue, Math.round(expectedValue * 100) / 100);
  assert.equal(totals.lowStock, 0);
  await db.close();
});

test('compaction writes a snapshot, rotates the log and keeps the state', async () => {
  const dir = tempDir();
  try {
    const db = await openDatabase({ sink: new FsSink(dir) });
    const { steps } = buildWorkload({ orders: 20 });
    await runSteps(db, steps);
    const before = db.digestString();
    const logBefore = fs.statSync(activeLog(dir)).size;

    const result = await db.compact();
    assert.equal(result.generation, 2);
    assert.ok(fs.existsSync(path.join(dir, 'snapshot')));
    assert.deepEqual(logFiles(dir), ['log-2.log']);
    assert.ok(fs.statSync(activeLog(dir)).size < logBefore);
    await db.close();

    const again = await openDatabase({ sink: new FsSink(dir) });
    assert.equal(again.digestString(), before);
    assert.equal(again.logInfo().recordsReplayed, 0);
    assert.deepEqual(again.verifyIndexes(), { ok: true, mismatches: [] });

    // And the database keeps working from the new generation.
    await again.commit((tx) => {
      tx.put('Order', {
        id: 'after-compaction',
        status: 'entregada',
        items: [{ product_id: 'prod-0000', quantity: 1 }],
        total: 20,
        payment_method: 'efectivo',
        sale_date: '2026-12-14',
      });
    });
    await again.close();

    const third = await openDatabase({ sink: new FsSink(dir) });
    assert.equal(third.count('Order'), 21);
    assert.deepEqual(third.verifyIndexes(), { ok: true, mismatches: [] });
    await third.close();
  } finally {
    removeDir(dir);
  }
});

test('a torn tail is discarded and the last committed state comes back', async () => {
  const dir = tempDir();
  try {
    const db = await openDatabase({ sink: new FsSink(dir) });
    const { steps } = buildWorkload({ orders: 12 });
    await runSteps(db, steps);
    const before = db.digestString();
    const orders = db.count('Order');
    await db.close();

    const file = activeLog(dir);
    const clean = fs.statSync(file).size;
    fs.appendFileSync(file, Buffer.from([0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]));

    const recovered = await inspect(dir);
    assert.equal(recovered.digest, before);
    assert.equal(recovered.orders, orders);
    assert.ok(recovered.info.discardedBytes >= 9);
    assert.equal(recovered.info.truncations, 1);
    assert.equal(fs.statSync(file).size, clean);
  } finally {
    removeDir(dir);
  }
});

test('a corrupted record stops replay at that record and the log is truncated', async () => {
  const dir = tempDir();
  try {
    const db = await openDatabase({ sink: new FsSink(dir) });
    const { steps } = buildWorkload({ orders: 12 });
    await runSteps(db, steps);
    await db.close();

    const file = activeLog(dir);
    const bytes = fs.readFileSync(file);
    // Corrupt the last record's payload.
    const corrupted = Buffer.from(bytes);
    corrupted[corrupted.length - 5] ^= 0xff;
    fs.writeFileSync(file, corrupted);

    const recovered = await inspect(dir);
    assert.ok(recovered.info.discardedBytes > 0);
    assert.equal(recovered.info.truncations, 1);
    assert.ok(recovered.orders < 12);
    assert.deepEqual(recovered.indexes, { ok: true, mismatches: [] });
    assert.equal(fs.statSync(file).size < corrupted.length, true);
  } finally {
    removeDir(dir);
  }
});

test('a snapshot that fails its checksum refuses to open instead of returning an empty database', async () => {
  const dir = tempDir();
  try {
    const db = await openDatabase({ sink: new FsSink(dir) });
    const { steps } = buildWorkload({ orders: 8 });
    await runSteps(db, steps);
    await db.compact();
    await db.close();

    const snapshotPath = path.join(dir, 'snapshot');
    const bytes = fs.readFileSync(snapshotPath);
    bytes[bytes.length - 10] ^= 0xff;
    fs.writeFileSync(snapshotPath, bytes);

    await assert.rejects(
      () => openDatabase({ sink: new FsSink(dir) }),
      /snapshot file failed its checksum/,
    );
  } finally {
    removeDir(dir);
  }
});

test('logs with no snapshot and no generation 1 refuse to open', async () => {
  const dir = tempDir();
  try {
    fs.writeFileSync(path.join(dir, 'log-3.log'), Buffer.alloc(12));
    await assert.rejects(() => openDatabase({ sink: new FsSink(dir) }), /base state is missing/);
  } finally {
    removeDir(dir);
  }
});

test('a closed database refuses further commits', async () => {
  const db = await openDatabase({ sink: new MemorySink() });
  await db.close();
  await assert.rejects(() => db.commit((tx) => tx.put('Product', { id: 'p1' })), /database is closed/);
});

test('an unknown collection is rejected before anything is written', async () => {
  const db = await openDatabase({ sink: new MemorySink() });
  await assert.rejects(
    () => db.commit((tx) => tx.put('Nonsense', { id: 'x' })),
    /unknown collection/,
  );
  assert.equal(db.stats.commits, 1); // only the init record
  await db.close();
});

test('a document without an id is rejected', async () => {
  const db = await openDatabase({ sink: new MemorySink() });
  await assert.rejects(() => db.commit((tx) => tx.put('Product', { name: 'no id' })), /needs an id/);
  await db.close();
});

test('an empty transaction commits nothing and writes nothing', async () => {
  const db = await openDatabase({ sink: new MemorySink() });
  const result = await db.commit(() => {});
  assert.deepEqual(result, { committed: true, ops: 0 });
  await db.close();
});

test('a commit whose work throws leaves the database usable', async () => {
  const db = await openDatabase({ sink: new MemorySink() });
  await assert.rejects(
    () => db.commit(() => {
      throw new Error('caller blew up');
    }),
    /caller blew up/,
  );
  await db.commit((tx) => tx.put('Product', { id: 'p1', name: 'Café', price: 35 }));
  assert.equal(db.count('Product'), 1);
  await db.close();
});

test('a second commit while one is in flight is refused instead of interleaving', async () => {
  const db = await openDatabase({ sink: new MemorySink() });
  const first = db.commit(async (tx) => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    tx.put('Product', { id: 'p1', name: 'Café', price: 35 });
  });
  await assert.rejects(() => db.commit((tx) => tx.put('Product', { id: 'p2' })), /in flight/);
  await first;
  assert.equal(db.count('Product'), 1);
  await db.close();
});

test('compaction is refused while a commit is in flight', async () => {
  const db = await openDatabase({ sink: new MemorySink() });
  const first = db.commit(async (tx) => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    tx.put('Product', { id: 'p1', name: 'Café', price: 35 });
  });
  await assert.rejects(() => db.compact(), /cannot compact while a commit is in flight/);
  await first;
  await db.close();
});

test('commit waits for an asynchronous sink (the IndexedDB shape) before resolving', async () => {
  const inner = new MemorySink();
  let landed = 0;
  const sink = {
    list: () => inner.list(),
    read: (name) => inner.read(name),
    write: (name, bytes) => inner.write(name, bytes),
    remove: (name) => inner.remove(name),
    rename: (from, to) => inner.rename(from, to),
    syncDir: () => inner.syncDir(),
    open: async (name) => {
      const handle = await inner.open(name);
      return {
        ...handle,
        size: async () => handle.size(),
        writeAt: async (offset, bytes) => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          handle.writeAt(offset, bytes);
          landed += bytes.length;
        },
        fsync: async () => {},
        truncate: async (length) => handle.truncate(length),
        close: async () => {},
      };
    },
  };
  const db = await openDatabase({ sink });
  const before = landed;
  await db.commit((tx) => tx.put('Product', { id: 'p1', name: 'Café', price: 35 }));
  assert.ok(landed > before, 'commit resolved before the record bytes landed');
  await db.close();

  const again = await openDatabase({ sink });
  assert.equal(again.count('Product'), 1);
  await again.close();
});

test('compactEvery compacts from inside commit without tripping the busy guard', async () => {
  const sink = new MemorySink();
  const db = await openDatabase({ sink, compactEvery: 2 });
  await db.commit((tx) => tx.put('Product', { id: 'p1', name: 'Café', price: 35 }));
  await db.commit((tx) => tx.put('Product', { id: 'p2', name: 'Sopa', price: 55 }));
  assert.equal(db.logInfo().generation, 2);
  await db.commit((tx) => tx.put('Product', { id: 'p3', name: 'Agua', price: 30 }));
  assert.equal(db.count('Product'), 3);
  await db.close();

  const again = await openDatabase({ sink });
  assert.equal(again.count('Product'), 3);
  await again.close();
});

test('a quota failure mid-commit rejects, stops the instance, and recovery keeps the last good state', async () => {
  const inner = new MemorySink();
  let failWrites = false;
  const sink = {
    list: () => inner.list(),
    read: (name) => inner.read(name),
    write: (name, bytes) => inner.write(name, bytes),
    remove: (name) => inner.remove(name),
    rename: (from, to) => inner.rename(from, to),
    syncDir: () => inner.syncDir(),
    open: async (name) => {
      const handle = await inner.open(name);
      return {
        ...handle,
        writeAt: async (offset, bytes) => {
          if (failWrites) {
            const error = new Error('quota exceeded');
            error.name = 'QuotaExceededError';
            throw error;
          }
          handle.writeAt(offset, bytes);
        },
      };
    },
  };
  const db = await openDatabase({ sink });
  await db.commit((tx) => tx.put('Order', { id: 'ord-1', total: 65, sale_date: '2026-12-14', items: [] }));
  failWrites = true;
  await assert.rejects(
    () => db.commit((tx) => tx.put('Order', { id: 'ord-2', total: 35, sale_date: '2026-12-14', items: [] })),
    /quota exceeded/,
  );
  await assert.rejects(() => db.commit((tx) => tx.put('Order', { id: 'ord-3', total: 1 })), /unusable/);
  await db.close();

  failWrites = false;
  const again = await openDatabase({ sink });
  assert.equal(again.count('Order'), 1);
  assert.equal(again.get('Order', 'ord-1').total, 65);
  await again.close();
});
