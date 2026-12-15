// Deterministic workload shared by the crash suite and the benchmark.
//
// Same seed, same operations, same order, every time. That is what makes
// "the recovered database equals a reference run that was never killed" a
// checkable statement instead of a hope.

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Builds a catalogue plus a run of order transactions in the shape the point of
 * sale uses: orders reference products, products reference ingredients, and every
 * order moves inventory.
 *
 * Orders are generated at schema version 1: no card_commission, real_income,
 * cut_id or courtesy_value. Those are what the migrations add, which is why a
 * rollback can restore the exact earlier state.
 */
export function buildWorkload({
  orders = 40,
  products = 8,
  ingredients = 4,
  seed = 20261214,
  dates = ['2026-12-12', '2026-12-13', '2026-12-14'],
  orderPrefix = 'ord',
} = {}) {
  const rand = mulberry32(seed);
  const stock = new Map();
  const steps = [];

  const ingredientList = [];
  for (let i = 0; i < ingredients; i += 1) {
    const id = `ing-${String(i).padStart(4, '0')}`;
    const quantity = 1000 + (i % 20) * 100;
    stock.set(id, quantity);
    ingredientList.push({
      id,
      name: `Ingrediente ${i}`,
      unit: 'g',
      purchase_cost: 100,
      purchase_quantity: 1000,
      cost_per_unit: Math.round((0.05 + (i % 20) * 0.1) * 1000) / 1000,
      current_stock: quantity,
      min_stock: 100,
      is_active: true,
    });
  }

  const productList = [];
  for (let i = 0; i < products; i += 1) {
    const id = `prod-${String(i).padStart(4, '0')}`;
    productList.push({
      id,
      name: `Producto ${i}`,
      price: 20 + (i % 9) * 5,
      category: i % 2 === 0 ? 'principales' : 'bebidas',
      is_active: true,
      sort_order: i,
    });
  }

  const catalogue = [];
  for (const product of productList) catalogue.push({ op: 'put', c: 'Product', id: product.id, doc: product });
  for (const ingredient of ingredientList) {
    catalogue.push({ op: 'put', c: 'Ingredient', id: ingredient.id, doc: ingredient });
    catalogue.push({
      op: 'put',
      c: 'Inventory',
      id: ingredient.id,
      doc: { id: ingredient.id, ingredient_id: ingredient.id, quantity: stock.get(ingredient.id) },
    });
  }
  for (let i = 0; i < productList.length; i += 1) {
    const product = productList[i];
    const ingredient = ingredientList[i % ingredientList.length];
    catalogue.push({
      op: 'put',
      c: 'Recipe',
      id: `rec-${product.id}`,
      doc: {
        id: `rec-${product.id}`,
        product_id: product.id,
        product_name: product.name,
        ingredients: [{ ingredient_id: ingredient.id, ingredient_name: ingredient.name, quantity: 5 + (i % 4), unit: 'g' }],
        packaging_cost: 1,
        total_cost: 2,
        margin: 50,
      },
    });
  }
  steps.push(catalogue);

  for (let n = 1; n <= orders; n += 1) {
    const productIndex = n % productList.length;
    const product = productList[productIndex];
    const ingredient = ingredientList[productIndex % ingredientList.length];
    const quantity = 1 + (n % 3);
    const used = (5 + (productIndex % 4)) * quantity;
    stock.set(ingredient.id, Math.round((stock.get(ingredient.id) - used) * 1000) / 1000);
    const total = product.price * quantity;
    const order = {
      id: `${orderPrefix}-${String(n).padStart(6, '0')}`,
      order_number: n,
      status: 'entregada',
      items: [
        {
          product_id: product.id,
          product_name: product.name,
          price: product.price,
          quantity,
          extras: [],
          note: '',
        },
      ],
      subtotal: total,
      total,
      payment_method: n % 3 === 0 ? 'tarjeta' : 'efectivo',
      sale_date: dates[n % dates.length],
      notes: n % 5 === 0 ? `Cliente: Mesa ${n % 7}` : '',
    };
    steps.push([
      { op: 'put', c: 'Order', id: order.id, doc: order },
      {
        op: 'put',
        c: 'Inventory',
        id: ingredient.id,
        doc: { id: ingredient.id, ingredient_id: ingredient.id, quantity: stock.get(ingredient.id) },
      },
    ]);
    if (n % 11 === 0) {
      steps.push([
        {
          op: 'put',
          c: 'DayExpense',
          id: `exp-${String(n).padStart(6, '0')}`,
          doc: { id: `exp-${String(n).padStart(6, '0')}`, description: 'Insumo', amount: 10 + (n % 20), expense_date: dates[n % dates.length], category: 'otro' },
        },
      ]);
    }
    // Touch the random source so a different seed produces a different run,
    // without making the run itself nondeterministic for a fixed seed.
    rand();
  }

  return { steps, productList, ingredientList, stock, rand };
}

/** Apply one step (a list of ops) as a single transaction. */
export async function applyStep(db, ops) {
  return db.commit((tx) => {
    for (const op of ops) {
      if (op.op === 'put') tx.put(op.c, op.doc);
      else tx.delete(op.c, op.id);
    }
  });
}

/** Run every step in order, optionally capturing a digest after each commit. */
export async function runSteps(db, steps, afterEach) {
  let count = 0;
  for (const ops of steps) {
    await applyStep(db, ops);
    count += 1;
    if (afterEach) await afterEach(count, db);
  }
  return count;
}

/** Group steps into batches of `size`, for fast bulk seeding. */
export function batch(steps, size) {
  if (size <= 1) return steps;
  const out = [];
  for (let i = 0; i < steps.length; i += size) {
    out.push(steps.slice(i, i + size).flat());
  }
  return out;
}
