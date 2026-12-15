// The database state: named collections of documents, plus the schema version.
//
// State changes are driven by operations read out of the log. Operations are
// recorded already resolved (the new document, not the intent to compute one),
// so replaying a log is deterministic and independent of the code that produced
// it.

export const COLLECTIONS = [
  'Product',
  'Ingredient',
  'Recipe',
  'Container',
  'Order',
  'CashCut',
  'DayExpense',
  'InventoryCount',
  'StockAdjustment',
  'Inventory',
];

export function createEmptyState() {
  const collections = {};
  for (const name of COLLECTIONS) collections[name] = new Map();
  return { schemaVersion: 0, collections };
}

export function assertCollection(name) {
  if (!COLLECTIONS.includes(name)) {
    throw new Error(`unknown collection "${name}"; expected one of ${COLLECTIONS.join(', ')}`);
  }
}

export function applyOp(state, op) {
  assertCollection(op.c);
  const collection = state.collections[op.c];
  if (op.op === 'put') collection.set(op.id, op.doc);
  else if (op.op === 'delete') collection.delete(op.id);
  else throw new Error(`unknown op "${op.op}"`);
}

export function applyOps(state, ops) {
  for (const op of ops) applyOp(state, op);
}

export function serializeState(state) {
  const collections = {};
  for (const name of COLLECTIONS) {
    collections[name] = [...state.collections[name].values()];
  }
  return { schemaVersion: state.schemaVersion, collections };
}

export function deserializeState(raw) {
  const state = createEmptyState();
  state.schemaVersion = raw.schemaVersion || 0;
  for (const name of COLLECTIONS) {
    const docs = raw.collections?.[name] || [];
    const map = new Map();
    for (const doc of docs) map.set(doc.id, doc);
    state.collections[name] = map;
  }
  return state;
}

export function cloneState(state) {
  return deserializeState(serializeState(state));
}

function sortById(docs) {
  return [...docs].sort((a, b) => String(a.id).localeCompare(String(b.id)));
}

/**
 * A canonical, order-independent view of everything that must survive a crash.
 * Two databases with the same digest are the same database.
 */
export function digest(state) {
  const out = { schemaVersion: state.schemaVersion, collections: {} };
  for (const name of COLLECTIONS) {
    out.collections[name] = sortById(state.collections[name].values()).map((doc) => {
      const keys = Object.keys(doc).sort();
      const normalized = {};
      for (const key of keys) normalized[key] = doc[key];
      return normalized;
    });
  }
  return out;
}

export function digestString(state) {
  return JSON.stringify(digest(state));
}
