// Versioned schema migrations.
//
// Each step is a pure function from the current state to the operations that
// move it one version forward (`up`) or one version back (`down`). The engine
// writes one log record per step, so a step either lands completely or not at
// all, and a process killed in the middle of a migration reopens at the last
// version that committed.
//
// The `down` path exists so a migration can be rolled back after the fact, not
// only before it starts: `migrateDown(n)` applies the inverses through the same
// log and restores the exact previous state.

export const SCHEMA_VERSION = 3;
export const CARD_COMMISSION_RATE = 0.035;

function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function withoutKeys(doc, keys) {
  const copy = { ...doc };
  for (const key of keys) delete copy[key];
  return copy;
}

export const MIGRATIONS = [
  {
    id: 'v2-order-money',
    from: 1,
    to: 2,
    summary: 'Orders carry card_commission and real_income so cash cuts do not have to recompute them.',
    up(state) {
      const ops = [];
      for (const order of state.collections.Order.values()) {
        const total = Number(order.total) || 0;
        const commission = order.payment_method === 'tarjeta' ? round2(total * CARD_COMMISSION_RATE) : 0;
        ops.push({
          op: 'put',
          c: 'Order',
          id: order.id,
          doc: { ...order, card_commission: commission, real_income: round2(total - commission) },
        });
      }
      return ops;
    },
    down(state) {
      const ops = [];
      for (const order of state.collections.Order.values()) {
        ops.push({ op: 'put', c: 'Order', id: order.id, doc: withoutKeys(order, ['card_commission', 'real_income']) });
      }
      return ops;
    },
  },
  {
    id: 'v3-cut-links',
    from: 2,
    to: 3,
    summary: 'Orders link to the cash cut that closed them and record courtesy value; every ingredient gets an inventory row.',
    up(state) {
      const ops = [];
      for (const order of state.collections.Order.values()) {
        ops.push({
          op: 'put',
          c: 'Order',
          id: order.id,
          doc: {
            ...order,
            cut_id: order.cut_id === undefined ? null : order.cut_id,
            courtesy_value: order.courtesy_value === undefined ? 0 : order.courtesy_value,
          },
        });
      }
      for (const ingredient of state.collections.Ingredient.values()) {
        if (state.collections.Inventory.has(ingredient.id)) continue;
        ops.push({
          op: 'put',
          c: 'Inventory',
          id: ingredient.id,
          doc: {
            id: ingredient.id,
            ingredient_id: ingredient.id,
            quantity: Number(ingredient.current_stock) || 0,
            origin: 'migration-v3',
          },
        });
      }
      return ops;
    },
    down(state) {
      const ops = [];
      for (const order of state.collections.Order.values()) {
        ops.push({ op: 'put', c: 'Order', id: order.id, doc: withoutKeys(order, ['cut_id', 'courtesy_value']) });
      }
      for (const doc of state.collections.Inventory.values()) {
        if (doc.origin === 'migration-v3') ops.push({ op: 'delete', c: 'Inventory', id: doc.id });
      }
      return ops;
    },
  },
];

export function stepFrom(version) {
  return MIGRATIONS.find((step) => step.from === version);
}

export function stepTo(version) {
  return MIGRATIONS.find((step) => step.to === version);
}
