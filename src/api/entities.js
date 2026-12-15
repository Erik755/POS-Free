const STORAGE_KEY = 'pos_free_database_v1';

export const ENTITY_NAMES = [
  'Product',
  'Ingredient',
  'Recipe',
  'Container',
  'Order',
  'CashCut',
  'DayExpense',
  'InventoryCount',
  'StockAdjustment',
];

function todayKey() {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

function seedDatabase() {
  const now = new Date().toISOString();
  const today = todayKey();
  const stamp = (record) => ({ created_date: now, updated_date: now, ...record });
  return {
    Product: [
      stamp({ id: 'prod_sandwich', name: 'Sándwich clásico', price: 65, category: 'principales', description: 'Sándwich de ejemplo', is_active: true, sort_order: 1 }),
      stamp({ id: 'prod_ensalada', name: 'Ensalada fresca', price: 75, category: 'principales', description: 'Ensalada de ejemplo', is_active: true, sort_order: 2 }),
      stamp({ id: 'prod_sopa', name: 'Sopa del día', price: 55, category: 'principales', description: 'Sopa de ejemplo', is_active: true, sort_order: 3 }),
      stamp({ id: 'prod_agua', name: 'Agua fresca', price: 30, category: 'bebidas', description: 'Bebida de ejemplo', is_active: true, sort_order: 4 }),
      stamp({ id: 'prod_cafe', name: 'Café', price: 35, category: 'bebidas', description: 'Café de ejemplo', is_active: true, sort_order: 5 }),
    ],
    Ingredient: [
      stamp({ id: 'ing_pan', name: 'Pan', unit: 'pieza', purchase_cost: 60, purchase_quantity: 20, cost_per_unit: 3, current_stock: 40, min_stock: 10, tolerance: 2, is_active: true }),
      stamp({ id: 'ing_queso', name: 'Queso', unit: 'g', purchase_cost: 120, purchase_quantity: 1000, cost_per_unit: 0.12, current_stock: 2000, min_stock: 300, tolerance: 30, is_active: true }),
      stamp({ id: 'ing_jamon', name: 'Jamón', unit: 'g', purchase_cost: 160, purchase_quantity: 1000, cost_per_unit: 0.16, current_stock: 1800, min_stock: 300, tolerance: 30, is_active: true }),
      stamp({ id: 'ing_lechuga', name: 'Lechuga', unit: 'g', purchase_cost: 45, purchase_quantity: 1000, cost_per_unit: 0.045, current_stock: 1200, min_stock: 200, tolerance: 30, is_active: true }),
      stamp({ id: 'ing_cafe', name: 'Café molido', unit: 'g', purchase_cost: 180, purchase_quantity: 1000, cost_per_unit: 0.18, current_stock: 1000, min_stock: 150, tolerance: 20, is_active: true }),
    ],
    Container: [
      stamp({ id: 'ctr_grande', name: 'Recipiente grande', tare_weight: 85, unit: 'g', is_active: true }),
      stamp({ id: 'ctr_chico', name: 'Recipiente chico', tare_weight: 45, unit: 'g', is_active: true }),
    ],
    Recipe: [
      stamp({
        id: 'rec_sandwich', product_id: 'prod_sandwich', product_name: 'Sándwich clásico',
        ingredients: [
          { ingredient_id: 'ing_pan', ingredient_name: 'Pan', quantity: 2, unit: 'pieza' },
          { ingredient_id: 'ing_queso', ingredient_name: 'Queso', quantity: 30, unit: 'g' },
          { ingredient_id: 'ing_jamon', ingredient_name: 'Jamón', quantity: 40, unit: 'g' },
          { ingredient_id: 'ing_lechuga', ingredient_name: 'Lechuga', quantity: 20, unit: 'g' },
        ],
        packaging_cost: 2, total_cost: 15.5, margin: 76.2,
      }),
      stamp({
        id: 'rec_cafe', product_id: 'prod_cafe', product_name: 'Café',
        ingredients: [{ ingredient_id: 'ing_cafe', ingredient_name: 'Café molido', quantity: 12, unit: 'g' }],
        packaging_cost: 1, total_cost: 3.16, margin: 91,
      }),
    ],
    Order: [
      stamp({
        id: 'ord_demo_1', order_number: 1, status: 'entregada',
        items: [{ product_id: 'prod_sandwich', product_name: 'Sándwich clásico', price: 65, quantity: 1, extras: [], note: '' }],
        subtotal: 65, total: 65, payment_method: 'efectivo', card_commission: 0, real_income: 65,
        notes: 'Cliente: Demo', sale_date: today, cut_id: null, courtesy_value: 0, inventory_restored: false,
      }),
      stamp({
        id: 'ord_demo_2', order_number: 2, status: 'pendiente',
        items: [{ product_id: 'prod_cafe', product_name: 'Café', price: 35, quantity: 2, extras: [], note: '' }],
        subtotal: 70, total: 70, payment_method: 'tarjeta', card_commission: 2.45, real_income: 68,
        notes: 'Cliente: Mesa 1', sale_date: today, cut_id: null, courtesy_value: 0, inventory_restored: false,
      }),
    ],
    CashCut: [],
    DayExpense: [
      stamp({ id: 'exp_demo_1', description: 'Hielo (ejemplo)', amount: 30, expense_date: today, category: 'otro', cut_id: null }),
    ],
    InventoryCount: [],
    StockAdjustment: [],
  };
}

let memoryDatabase = null;

function storage() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function loadDatabase() {
  if (memoryDatabase) return memoryDatabase;
  const store = storage();
  try {
    const raw = store?.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && ENTITY_NAMES.every((name) => Array.isArray(parsed[name]))) {
        memoryDatabase = parsed;
        return memoryDatabase;
      }
    }
  } catch {
    // Datos locales dañados: se vuelve a sembrar el ejemplo.
  }
  memoryDatabase = seedDatabase();
  saveDatabase();
  return memoryDatabase;
}

function saveDatabase() {
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify(memoryDatabase));
  } catch (error) {
    console.error('No se pudieron guardar los datos locales', error);
  }
}

export function resetLocalDatabase() {
  memoryDatabase = seedDatabase();
  saveDatabase();
  return structuredClone(memoryDatabase);
}

function clone(value) {
  return value == null ? value : structuredClone(value);
}

function makeId(entityName) {
  const random = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `${entityName.toLowerCase()}_${random}`;
}

function matches(record, query = {}) {
  return Object.entries(query || {}).every(([key, value]) => {
    if (value === undefined) return true;
    return record[key] === value;
  });
}

function sortRecords(records, sort = 'created_date') {
  const descending = String(sort || '').startsWith('-');
  const field = descending ? String(sort).slice(1) : String(sort || 'created_date');
  return [...records].sort((a, b) => {
    const av = a[field];
    const bv = b[field];
    if (av === bv) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    const result = typeof av === 'number' && typeof bv === 'number'
      ? av - bv
      : String(av).localeCompare(String(bv), 'es', { numeric: true });
    return descending ? -result : result;
  });
}

function page(records, limit, skip = 0) {
  const start = Math.max(0, Number(skip) || 0);
  if (limit == null) return records.slice(start);
  return records.slice(start, start + Math.max(0, Number(limit) || 0));
}

function createEntityHandler(entityName) {
  return {
    async list(sort = 'created_date', limit, skip = 0) {
      const records = loadDatabase()[entityName];
      return clone(page(sortRecords(records, sort), limit, skip));
    },
    async filter(query = {}, sort = 'created_date', limit, skip = 0) {
      const records = loadDatabase()[entityName].filter((record) => matches(record, query));
      return clone(page(sortRecords(records, sort), limit, skip));
    },
    async get(id) {
      const record = loadDatabase()[entityName].find((item) => item.id === id);
      if (!record) {
        const error = new Error(`Registro no encontrado: ${entityName}/${id}`);
        error.status = 404;
        throw error;
      }
      return clone(record);
    },
    async create(payload = {}) {
      const database = loadDatabase();
      const now = new Date().toISOString();
      const record = {
        ...clone(payload),
        id: payload.id || makeId(entityName),
        created_date: payload.created_date || now,
        updated_date: now,
      };
      if (database[entityName].some((item) => item.id === record.id)) {
        throw new Error(`Ya existe un registro con id ${record.id}`);
      }
      database[entityName].push(record);
      saveDatabase();
      return clone(record);
    },
    async update(id, payload = {}) {
      const database = loadDatabase();
      const index = database[entityName].findIndex((item) => item.id === id);
      if (index < 0) {
        const error = new Error(`Registro no encontrado: ${entityName}/${id}`);
        error.status = 404;
        throw error;
      }
      database[entityName][index] = {
        ...database[entityName][index],
        ...clone(payload),
        id,
        updated_date: new Date().toISOString(),
      };
      saveDatabase();
      return clone(database[entityName][index]);
    },
    async delete(id) {
      const database = loadDatabase();
      const before = database[entityName].length;
      database[entityName] = database[entityName].filter((item) => item.id !== id);
      if (database[entityName].length === before) {
        const error = new Error(`Registro no encontrado: ${entityName}/${id}`);
        error.status = 404;
        throw error;
      }
      saveDatabase();
      return { id };
    },
    async deleteMany(query = {}) {
      const database = loadDatabase();
      const before = database[entityName].length;
      database[entityName] = database[entityName].filter((item) => !matches(item, query));
      saveDatabase();
      return { ok: true, deleted: before - database[entityName].length };
    },
    async bulkCreate(rows = []) {
      const created = [];
      for (const row of rows) created.push(await this.create(row));
      return created;
    },
    subscribe() {
      return () => {};
    },
  };
}

export function createEntities() {
  return Object.fromEntries(ENTITY_NAMES.map((name) => [name, createEntityHandler(name)]));
}
