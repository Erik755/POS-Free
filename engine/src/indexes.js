// Secondary indexes.
//
// The indexes are derived state. They are rebuilt from the log on every open, so
// a process that dies in the middle of updating them loses nothing: the log is
// the only authority and the next open reconstructs them from it.

export class Indexes {
  constructor() {
    this.byProduct = new Map(); // product id  -> Set(order id)
    this.byDate = new Map(); //    sale date   -> Set(order id)
    this.byCut = new Map(); //     cash cut id -> Set(order id)
  }

  addTo(map, key, value) {
    if (key === undefined || key === null || key === '') return;
    let bucket = map.get(key);
    if (!bucket) {
      bucket = new Set();
      map.set(key, bucket);
    }
    bucket.add(value);
  }

  removeFrom(map, key, value) {
    if (key === undefined || key === null || key === '') return;
    const bucket = map.get(key);
    if (!bucket) return;
    bucket.delete(value);
    if (bucket.size === 0) map.delete(key);
  }

  indexOrder(order) {
    if (!order || order.id === undefined) return;
    for (const item of order.items || []) {
      this.addTo(this.byProduct, item.product_id, order.id);
    }
    this.addTo(this.byDate, order.sale_date, order.id);
    this.addTo(this.byCut, order.cut_id, order.id);
  }

  unindexOrder(order) {
    if (!order || order.id === undefined) return;
    for (const item of order.items || []) {
      this.removeFrom(this.byProduct, item.product_id, order.id);
    }
    this.removeFrom(this.byDate, order.sale_date, order.id);
    this.removeFrom(this.byCut, order.cut_id, order.id);
  }

  applyOps(state, ops) {
    for (const op of ops) {
      if (op.c !== 'Order') continue;
      const previous = state.collections.Order.get(op.id);
      if (previous) this.unindexOrder(previous);
      if (op.op === 'put') this.indexOrder(op.doc);
    }
  }

  rebuild(state) {
    this.byProduct = new Map();
    this.byDate = new Map();
    this.byCut = new Map();
    for (const order of state.collections.Order.values()) this.indexOrder(order);
  }

  ordersForProduct(productId) {
    return [...(this.byProduct.get(productId) || [])];
  }

  ordersOnDate(date) {
    return [...(this.byDate.get(date) || [])];
  }

  ordersInCut(cutId) {
    return [...(this.byCut.get(cutId) || [])];
  }

  /** Compare the live indexes against indexes derived from the data. */
  verify(state) {
    const expected = new Indexes();
    expected.rebuild(state);
    const mismatches = [];
    const compare = (name, actual, wanted) => {
      const a = [...actual.entries()].map(([k, v]) => `${k}:${[...v].sort().join(',')}`).sort();
      const b = [...wanted.entries()].map(([k, v]) => `${k}:${[...v].sort().join(',')}`).sort();
      if (JSON.stringify(a) !== JSON.stringify(b)) mismatches.push(name);
    };
    compare('byProduct', this.byProduct, expected.byProduct);
    compare('byDate', this.byDate, expected.byDate);
    compare('byCut', this.byCut, expected.byCut);
    return { ok: mismatches.length === 0, mismatches };
  }

  sizes() {
    let productEntries = 0;
    let productLinks = 0;
    for (const bucket of this.byProduct.values()) {
      productEntries += 1;
      productLinks += bucket.size;
    }
    let dateEntries = 0;
    for (const bucket of this.byDate.values()) dateEntries += 1;
    return { productEntries, productLinks, dateEntries };
  }
}
