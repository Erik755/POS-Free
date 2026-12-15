import { fetchAllRecords } from '@/lib/fetchAll';
import { getOrderClientId } from '@/lib/utils';

export const BACKUP_ENTITIES = ['Product', 'Ingredient', 'Recipe', 'Container', 'Order', 'InventoryCount', 'StockAdjustment', 'CashCut', 'DayExpense'];

export const ENTITY_LABELS = {
  Product: 'Productos',
  Ingredient: 'Ingredientes',
  Recipe: 'Recetas',
  Container: 'Recipientes',
  Order: 'Órdenes',
  InventoryCount: 'Conteos de inventario',
  StockAdjustment: 'Ajustes de inventario',
  CashCut: 'Cortes de caja',
  DayExpense: 'Gastos',
};

// Orden de importación: primero lo que otros registros referencian
const IMPORT_ORDER = ['Product', 'Ingredient', 'Container', 'Recipe', 'CashCut', 'Order', 'DayExpense', 'InventoryCount', 'StockAdjustment'];

const SYSTEM_FIELDS = new Set(['id', '_id', 'created_date', 'updated_date', 'created_by_id', 'created_by', 'is_sample']);

const norm = (v) => String(v ?? '').trim().toLowerCase();
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const stripSystemFields = (record) => {
  const clean = {};
  for (const [k, v] of Object.entries(record)) {
    if (!SYSTEM_FIELDS.has(k)) clean[k] = v;
  }
  return clean;
};

// Catálogo: el nombre identifica al registro (no puede haber dos "Café").
const CATALOG_KEY_FNS = {
  Product: (r) => (r.name ? `name:${norm(r.name)}` : null),
  Ingredient: (r) => (r.name ? `name:${norm(r.name)}` : null),
  Container: (r) => (r.name ? `name:${norm(r.name)}` : null),
  Recipe: (r) => (r.product_id ? `product:${r.product_id}` : r.product_name ? `pname:${norm(r.product_name)}` : null),
};

// Movimientos (ventas, cortes, gastos, conteos, ajustes): dos registros pueden
// ser legítimamente idénticos (ej. dos gastos de "Hielo $30" el mismo día).
// Por eso NO se usa una llave única: se usa una "huella" con TODOS los datos y
// se compara por CANTIDAD contra lo que YA está en la base: si el archivo trae
// 3 gastos idénticos y la base ya tiene 1, se importan 2. Si la base está vacía,
// se importan los 3. Nunca se colapsan registros iguales dentro del archivo.
const TX_FINGERPRINT_FNS = {
  CashCut: (r) => JSON.stringify(['cut', r.cut_date, r.total_sales, r.total_cash, r.total_card, r.total_transfer, r.total_courtesy, r.num_courtesy || 0, r.num_sales, r.cancellations, r.expenses, r.counted_cash, r.expected_cash, r.terminal_sales, r.cash_difference, r.notes || '']),
  Order: (r) => {
    const clientId = getOrderClientId(r.notes);
    if (clientId) return `cid:${clientId}`; // identificador único del cobro
    return JSON.stringify(['order', r.order_number, r.sale_date, r.total, r.subtotal, r.courtesy_value || 0, r.payment_method, r.items || [], r.notes || '']);
  },
  DayExpense: (r) => JSON.stringify(['exp', r.expense_date, norm(r.description), Number(r.amount), r.category || '', r.cut_id || '']),
  InventoryCount: (r) => JSON.stringify(['cnt', r.ingredient_id, r.expected_stock, r.counted_stock, r.difference, r.difference_money, r.reason || '', r.comment || '', r.count_type || '', r.measurements || []]),
  StockAdjustment: (r) => JSON.stringify(['adj', r.ingredient_id, r.previous_quantity, r.new_quantity, r.difference, r.reason || '', r.comment || '', r.adjusted_by || '']),
};

export const SKIP_REASON_LABELS = {
  same_id: 'ya existe con el mismo id',
  same_name: 'ya existe uno con el mismo nombre',
  same_sale: 'ya existe la misma venta (mismo identificador de cobro)',
  identical: 'ya estaban en la base con los mismos datos',
};

/**
 * Lee y valida el archivo. Lanza un Error con mensaje claro si no sirve.
 * No escribe nada.
 */
export function parseBackupFile(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('El archivo no es un respaldo válido (no se pudo leer el JSON). No se importó nada.');
  }
  if (!isPlainObject(data)) {
    throw new Error('El archivo no tiene el formato de respaldo de la app. No se importó nada.');
  }
  const known = BACKUP_ENTITIES.filter(e => e in data);
  if (known.length === 0) {
    throw new Error('El archivo no contiene datos de la app (productos, órdenes, etc.). No se importó nada.');
  }
  for (const entity of known) {
    const records = data[entity];
    if (!Array.isArray(records) || records.some(r => !isPlainObject(r))) {
      throw new Error(`La sección "${ENTITY_LABELS[entity] || entity}" del archivo está dañada. No se importó nada.`);
    }
  }
  return data;
}

export function summarizeBackup(data) {
  const counts = {};
  for (const entity of BACKUP_ENTITIES) {
    if (Array.isArray(data[entity])) counts[entity] = data[entity].length;
  }
  return counts;
}

/**
 * Importa sin duplicar. Omite registros con el mismo id; en el catálogo,
 * también los que tienen el mismo nombre; en movimientos, solo cuando la base
 * ya tiene un registro idéntico sin "usar" (comparación por cantidad).
 * Re-conecta las referencias (receta→producto/ingrediente, orden/gasto→corte,
 * conteos→ingrediente) a los ids correctos.
 */
export async function importBackup(data, entities, { onProgress } = {}) {
  const result = { created: {}, skipped: {}, skippedReasons: {}, invalid: {}, warnings: [], totalCreated: 0, totalSkipped: 0, totalInvalid: 0 };
  const idMaps = {};      // entity -> Map(idEnArchivo -> idReal)
  const existingIds = {}; // entity -> Set(id)
  const nameIndex = {};   // entity -> Map(nombre -> id) (Product / Ingredient)

  const resolveId = (entity, oldId, name) => {
    if (oldId && idMaps[entity]?.has(oldId)) return idMaps[entity].get(oldId);
    if (oldId && existingIds[entity]?.has(oldId)) return oldId;
    if (name && nameIndex[entity]?.has(norm(name))) return nameIndex[entity].get(norm(name));
    return null;
  };

  const skip = (entity, reason) => {
    result.skipped[entity]++;
    result.totalSkipped++;
    result.skippedReasons[entity][reason] = (result.skippedReasons[entity][reason] || 0) + 1;
  };

  try {
    for (const entity of IMPORT_ORDER) {
      const api = entities[entity];
      idMaps[entity] = new Map();
      // Se leen los existentes aunque el archivo no traiga esta entidad (para re-conectar referencias)
      const existing = api ? await fetchAllRecords(api) : [];
      existingIds[entity] = new Set(existing.map(r => r.id));
      nameIndex[entity] = new Map();
      for (const r of existing) {
        if (r.name && !nameIndex[entity].has(norm(r.name))) nameIndex[entity].set(norm(r.name), r.id);
      }

      const catalogKeyFn = CATALOG_KEY_FNS[entity];
      const txFn = TX_FINGERPRINT_FNS[entity];
      // Catálogo: llave -> id (incluye lo que se va creando)
      const catalogKeys = new Map();
      // Movimientos: huella -> ids existentes aún no "usados" por un registro del archivo
      const pool = new Map();
      const fingerprintOfExisting = new Map();
      for (const r of existing) {
        if (catalogKeyFn) {
          const k = catalogKeyFn(r);
          if (k && !catalogKeys.has(k)) catalogKeys.set(k, r.id);
        }
        if (txFn) {
          const fp = txFn(r);
          fingerprintOfExisting.set(r.id, fp);
          if (!pool.has(fp)) pool.set(fp, []);
          pool.get(fp).push(r.id);
        }
      }

      const records = Array.isArray(data[entity]) ? data[entity] : [];
      if (!api || records.length === 0) continue;
      result.created[entity] = 0;
      result.skipped[entity] = 0;
      result.skippedReasons[entity] = {};
      result.invalid[entity] = 0;

      // 1ª pasada: los que ya existen con el MISMO id "apartan" su registro,
      // para que otro registro idéntico del archivo no se empate con él.
      if (txFn) {
        for (const record of records) {
          if (record.id && existingIds[entity].has(record.id)) {
            const fp = fingerprintOfExisting.get(record.id);
            const ids = pool.get(fp);
            if (ids) {
              const i = ids.indexOf(record.id);
              if (i >= 0) ids.splice(i, 1);
            }
          }
        }
      }

      for (const record of records) {
        const oldId = record.id;
        const rest = stripSystemFields(record);

        // ¿Ya existe con el mismo id?
        if (oldId && existingIds[entity].has(oldId)) {
          idMaps[entity].set(oldId, oldId);
          skip(entity, 'same_id');
          continue;
        }

        // Re-conectar referencias
        if (entity === 'Recipe') {
          const productId = resolveId('Product', rest.product_id, rest.product_name);
          if (!productId) {
            result.invalid[entity]++;
            result.totalInvalid++;
            result.warnings.push(`Receta "${rest.product_name || '(sin nombre)'}" omitida: su producto no existe.`);
            continue;
          }
          rest.product_id = productId;
          if (Array.isArray(rest.ingredients)) {
            rest.ingredients = rest.ingredients.map(ri => {
              if (!isPlainObject(ri)) return ri;
              const ingId = resolveId('Ingredient', ri.ingredient_id, ri.ingredient_name);
              if (!ingId) {
                result.warnings.push(`Receta "${rest.product_name}": el ingrediente "${ri.ingredient_name || ri.ingredient_id}" no existe.`);
                return ri;
              }
              return { ...ri, ingredient_id: ingId };
            });
          }
        }
        if ((entity === 'Order' || entity === 'DayExpense') && rest.cut_id) {
          rest.cut_id = resolveId('CashCut', rest.cut_id) || rest.cut_id;
        }
        if (entity === 'Order' && Array.isArray(rest.items)) {
          rest.items = rest.items.map(it => {
            if (!isPlainObject(it) || !it.product_id) return it;
            const pid = resolveId('Product', it.product_id, it.product_name);
            return pid ? { ...it, product_id: pid } : it;
          });
        }
        if ((entity === 'InventoryCount' || entity === 'StockAdjustment') && rest.ingredient_id) {
          rest.ingredient_id = resolveId('Ingredient', rest.ingredient_id, rest.ingredient_name) || rest.ingredient_id;
        }

        let catalogKey = null;
        if (catalogKeyFn) {
          catalogKey = catalogKeyFn(rest);
          if (catalogKey && catalogKeys.has(catalogKey)) {
            if (oldId) idMaps[entity].set(oldId, catalogKeys.get(catalogKey));
            skip(entity, 'same_name');
            continue;
          }
        }
        if (txFn) {
          const fp = txFn(rest);
          const ids = pool.get(fp);
          if (ids && ids.length > 0) {
            const matchedId = ids.shift(); // se "usa": no vuelve a empatar con otro
            if (oldId) idMaps[entity].set(oldId, matchedId);
            skip(entity, fp.startsWith('cid:') ? 'same_sale' : 'identical');
            continue;
          }
        }

        const created = await api.create(rest);
        const newId = created?.id;
        if (newId) {
          existingIds[entity].add(newId);
          if (oldId) idMaps[entity].set(oldId, newId);
          if (catalogKey) catalogKeys.set(catalogKey, newId);
          if (rest.name && !nameIndex[entity].has(norm(rest.name))) nameIndex[entity].set(norm(rest.name), newId);
        }
        result.created[entity]++;
        result.totalCreated++;
        if (onProgress) onProgress(result);
      }
    }
  } catch (error) {
    error.partialResult = result;
    throw error;
  }
  return result;
}
