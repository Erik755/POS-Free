// Same engine, written as a vitest spec for the review that asks for vitest.
// The authoritative suite is test/*.test.js on node:test, which needs no install.

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FsSink, MemorySink, openDatabase } from '../../src/index.js';
import { buildWorkload, runSteps } from '../../support/workload.js';

const order = (id, date) => ({
  id,
  order_number: 1,
  status: 'entregada',
  items: [{ product_id: 'p1', quantity: 1 }],
  total: 35,
  payment_method: 'efectivo',
  sale_date: date,
});

describe('storage engine', () => {
  it('commits, indexes and recovers', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-vitest-'));
    try {
      const db = await openDatabase({ sink: new FsSink(dir) });
      await db.commit((tx) => tx.put('Order', order('o1', '2026-12-14')));
      expect(db.ordersOnDate('2026-12-14')).toHaveLength(1);
      await db.compact();
      await db.close();

      const again = await openDatabase({ sink: new FsSink(dir) });
      expect(again.count('Order')).toBe(1);
      expect(again.verifyIndexes().ok).toBe(true);
      await again.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rolls a transaction back without writing', async () => {
    const db = await openDatabase({ sink: new MemorySink() });
    const before = db.digestString();
    const result = await db.commit((tx) => {
      tx.put('Order', order('o2', '2026-12-14'));
      tx.rollback();
    });
    expect(result.committed).toBe(false);
    expect(db.digestString()).toBe(before);
    await db.close();
  });

  it('migrates up and back to the same state', async () => {
    const db = await openDatabase({ sink: new MemorySink() });
    const { steps } = buildWorkload({ orders: 5 });
    await runSteps(db, steps);
    const atOne = db.digestString();
    await db.migrate();
    expect(db.schemaVersion).toBe(3);
    await db.migrateDown(1);
    expect(db.digestString()).toBe(atOne);
    await db.close();
  });
});
