import { db } from '@/api/db';

/**
 * Suma TODO lo que hay que descontar de cada ingrediente para un ticket completo.
 * Ej.: 2 sándwiches (30 g de queso c/u) + 1 ensalada (50 g de queso) = 110 g de queso.
 * @returns [{ ingredient_id, ingredient_name, amount }]
 */
export function computeIngredientDeductions(items, recipes) {
  const totals = new Map();
  for (const item of items || []) {
    const recipe = (recipes || []).find(r => r.product_id === item.product_id);
    if (!recipe?.ingredients) continue;
    for (const ri of recipe.ingredients) {
      if (!ri?.ingredient_id) continue;
      const amount = (Number(ri.quantity) || 0) * (Number(item.quantity) || 0);
      if (!amount) continue;
      const prev = totals.get(ri.ingredient_id);
      totals.set(ri.ingredient_id, {
        ingredient_id: ri.ingredient_id,
        ingredient_name: prev?.ingredient_name || ri.ingredient_name || '',
        amount: (prev?.amount || 0) + amount,
      });
    }
  }
  return Array.from(totals.values());
}

/* ------------------------------------------------------------------------
 * Bitácora de descuentos de inventario (guardada en este dispositivo).
 *
 * Cada descuento se identifica por  <id del cobro>|<id del ingrediente>.
 * Se anota ANTES de tocar el inventario y se borra solo cuando se confirma.
 * Así sobrevive a cambiar de pantalla, recargar o cerrar la app, y nunca se
 * aplica dos veces:
 *   - 'pendiente'   : seguro que NO se ha aplicado → se puede aplicar.
 *   - 'enviando'    : se mandó la actualización y no sabemos si llegó
 *                     (hubo un problema local). Antes de reintentar se revisa
 *                     el ingrediente: si sigue EXACTAMENTE igual que antes, no
 *                     llegó; si quedó con el valor que mandamos, sí llegó.
 *   - 'revisar'     : no se puede saber con certeza (alguien más cambió ese
 *                     ingrediente). NO se descuenta solo: se avisa para
 *                     revisarlo a mano en Inventariar.
 * ---------------------------------------------------------------------- */
const JOURNAL_KEY = 'pos_free_inventario_pendiente_v1';
const DONE_KEY = 'pos_free_inventario_aplicado_v1';
const MAX_DONE = 1000;
const listeners = new Set();

const storage = () => {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
};
const readJSON = (key, fallback) => {
  const s = storage();
  if (!s) return fallback;
  try {
    const v = JSON.parse(s.getItem(key) || 'null');
    return Array.isArray(v) ? v : fallback;
  } catch {
    return fallback;
  }
};
const writeJSON = (key, value) => {
  const s = storage();
  if (!s) return;
  try {
    s.setItem(key, JSON.stringify(value));
  } catch (e) {
    console.error('No se pudo guardar la bitácora de inventario', e);
  }
};

export const deductionKey = (clientId, ingredientId) => `${clientId}|${ingredientId}`;

export const getPendingInventory = () => readJSON(JOURNAL_KEY, []);
const getDoneKeys = () => readJSON(DONE_KEY, []);

const notify = () => {
  const snapshot = getPendingInventory();
  listeners.forEach(fn => { try { fn(snapshot); } catch { /* noop */ } });
};

export const subscribePendingInventory = (fn) => {
  listeners.add(fn);
  const onStorage = (e) => { if (e.key === JOURNAL_KEY) fn(getPendingInventory()); };
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(fn);
    if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
  };
};

// Lectura-modificación-escritura síncrona (no hay carreras dentro de la página)
const updateEntry = (key, patch) => {
  const list = getPendingInventory();
  const idx = list.findIndex(e => e.key === key);
  if (idx < 0) return;
  list[idx] = { ...list[idx], ...patch };
  writeJSON(JOURNAL_KEY, list);
  notify();
};

const completeEntry = (key) => {
  writeJSON(JOURNAL_KEY, getPendingInventory().filter(e => e.key !== key));
  const done = getDoneKeys().filter(k => k !== key);
  done.push(key);
  writeJSON(DONE_KEY, done.slice(-MAX_DONE));
  notify();
};

/** Quita un aviso de 'revisar' después de que el usuario lo revisó a mano. */
export const dismissPendingInventory = (key) => completeEntry(key);

/**
 * Anota los descuentos de una venta YA GUARDADA. Si ese cobro ya estaba
 * anotado o ya se había aplicado, no lo vuelve a anotar (no se duplica).
 */
export function enqueueDeductions(clientId, orderNumber, deductions) {
  if (!clientId || !deductions?.length) return 0;
  const list = getPendingInventory();
  const known = new Set([...list.map(e => e.key), ...getDoneKeys()]);
  let added = 0;
  for (const d of deductions) {
    const key = deductionKey(clientId, d.ingredient_id);
    if (known.has(key)) continue;
    known.add(key);
    list.push({
      key,
      clientId,
      orderNumber,
      ingredient_id: d.ingredient_id,
      ingredient_name: d.ingredient_name || '',
      amount: Number(d.amount) || 0,
      status: 'pendiente',
      createdAt: new Date().toISOString(),
    });
    added++;
  }
  writeJSON(JOURNAL_KEY, list);
  notify();
  return added;
}

const isNotFound = (err) => err?.status === 404 || err?.response?.status === 404;
const sameNumber = (a, b) => Math.abs((Number(a) || 0) - (Number(b) || 0)) < 1e-9;

// Procesa UN descuento de la bitácora. Regresa 'aplicado' | 'ya_estaba' | 'fallo' | 'revisar'
async function processEntry(entry) {
  let fresh;
  try {
    fresh = await db.entities.Ingredient.get(entry.ingredient_id);
  } catch (err) {
    if (isNotFound(err)) {
      // El ingrediente ya no existe: no hay nada que descontar
      completeEntry(entry.key);
      return 'aplicado';
    }
    updateEntry(entry.key, { lastError: err?.message || String(err) });
    return 'fallo';
  }
  const current = Number(fresh?.current_stock) || 0;

  if (entry.status === 'enviando') {
    const before = entry.before || {};
    const untouched = sameNumber(current, before.stock) &&
      (before.updated_date === undefined || fresh?.updated_date === before.updated_date);
    const landed = sameNumber(current, entry.target) &&
      (before.updated_date === undefined || fresh?.updated_date !== before.updated_date);
    if (landed) {
      // La actualización anterior SÍ llegó: no se vuelve a descontar
      completeEntry(entry.key);
      return 'ya_estaba';
    }
    if (!untouched) {
      updateEntry(entry.key, {
        status: 'revisar',
        lastError: `No se pudo confirmar si se descontó. Existencia antes: ${before.stock}, esperada después: ${entry.target}, actual: ${current}.`,
      });
      return 'revisar';
    }
    // Sigue exactamente igual que antes: la actualización no llegó → aplicar
  }

  const target = Math.max(0, current - entry.amount);
  // Se anota ANTES de mandar la actualización (por si se corta en medio)
  updateEntry(entry.key, {
    status: 'enviando',
    before: { stock: current, updated_date: fresh?.updated_date },
    target,
  });
  try {
    await db.entities.Ingredient.update(entry.ingredient_id, { current_stock: target });
  } catch (err) {
    updateEntry(entry.key, { lastError: err?.message || String(err) });
    return 'fallo';
  }
  completeEntry(entry.key);
  return 'aplicado';
}

let running = null;

/**
 * Aplica todo lo pendiente de la bitácora.
 * - Ingredientes distintos se procesan en paralelo (son registros distintos,
 *   no se pisan entre sí).
 * - Los descuentos del MISMO ingrediente se hacen uno tras otro, leyendo la
 *   existencia actual antes de cada uno.
 * - Los marcados 'revisar' nunca se aplican solos.
 * Si ya hay un proceso corriendo, espera a que termine y vuelve a revisar.
 * @returns { applied, alreadyApplied, failed, review, pending }
 */
export async function processPendingInventory() {
  while (running) {
    try { await running; } catch { /* noop */ }
  }
  const run = (async () => {
    const entries = getPendingInventory().filter(e => e.status !== 'revisar');
    const groups = new Map();
    for (const e of entries) {
      if (!groups.has(e.ingredient_id)) groups.set(e.ingredient_id, []);
      groups.get(e.ingredient_id).push(e);
    }
    const summary = { applied: 0, alreadyApplied: 0, failed: 0, review: 0 };
    await Promise.all(Array.from(groups.values()).map(async (group) => {
      for (const e of group) {
        const latest = getPendingInventory().find(x => x.key === e.key);
        if (!latest || latest.status === 'revisar') continue;
        let r;
        try {
          r = await processEntry(latest);
        } catch (err) {
          console.error(err);
          r = 'fallo';
        }
        if (r === 'aplicado') summary.applied++;
        else if (r === 'ya_estaba') summary.alreadyApplied++;
        else if (r === 'revisar') summary.review++;
        else {
          summary.failed++;
          // Si falla uno de este ingrediente, no seguir con el mismo ingrediente
          break;
        }
      }
    }));
    const left = getPendingInventory();
    summary.pending = left.length;
    summary.review = left.filter(e => e.status === 'revisar').length;
    summary.failedEntries = left.filter(e => e.status !== 'revisar');
    return summary;
  })();
  running = run;
  try {
    return await run;
  } finally {
    if (running === run) running = null;
  }
}


/* ------------------------------------------------------------------------
 * Devolución de inventario al cancelar una orden.
 * - Si el descuento aún está pendiente en este dispositivo: se quita (nunca
 *   se aplicó) y NO se suma stock.
 * - Si ya se aplicó (o no hay rastro local): se suma de nuevo el monto.
 * - Idempotente por clave restore|<clientId>|<ingredientId>.
 * ---------------------------------------------------------------------- */
const RESTORED_KEY = 'pos_free_inventario_restaurado_v1';

const getRestoredKeys = () => readJSON(RESTORED_KEY, []);
const markRestored = (key) => {
  if (!key) return;
  const done = getRestoredKeys().filter((k) => k !== key);
  done.push(key);
  writeJSON(RESTORED_KEY, done.slice(-MAX_DONE));
};

export const restoreKey = (clientId, ingredientId) => `restore|${clientId}|${ingredientId}`;

/** Quita descuentos pendientes de un cobro (aún no aplicados). */
export function dropPendingDeductionsForClient(clientId) {
  if (!clientId) return { dropped: 0, pendingEntries: [] };
  const list = getPendingInventory();
  const keep = [];
  const droppedEntries = [];
  for (const e of list) {
    if (e.clientId === clientId) droppedEntries.push(e);
    else keep.push(e);
  }
  if (droppedEntries.length) {
    writeJSON(JOURNAL_KEY, keep);
    notify();
  }
  return { dropped: droppedEntries.length, pendingEntries: droppedEntries };
}

/**
 * Devuelve al inventario lo descontado por una orden cancelada.
 * @returns {{ restored: number, skippedPending: number, skippedAlready: number, failed: number, errors: string[] }}
 */
export async function restoreInventoryForOrder(order, recipes) {
  const summary = { restored: 0, skippedPending: 0, skippedAlready: 0, failed: 0, errors: [] };
  if (!order?.items?.length) return summary;

  const clientId = order.client_id || '';
  const deductions = computeIngredientDeductions(order.items, recipes);
  if (!deductions.length) return summary;

  // 1) Lo que aún no se aplicó en este dispositivo: quitar de la bitácora, no devolver
  const pendingForClient = clientId
    ? getPendingInventory().filter((e) => e.clientId === clientId)
    : [];
  const pendingByIngredient = new Map(pendingForClient.map((e) => [e.ingredient_id, e]));
  if (clientId) dropPendingDeductionsForClient(clientId);

  const alreadyRestored = new Set(getRestoredKeys());
  const doneDeductionKeys = new Set(getDoneKeys());

  for (const d of deductions) {
    const ingredientId = d.ingredient_id;
    const amount = Number(d.amount) || 0;
    if (!ingredientId || !amount) continue;

    const rKey = clientId ? restoreKey(clientId, ingredientId) : null;
    if (rKey && alreadyRestored.has(rKey)) {
      summary.skippedAlready++;
      continue;
    }

    const pending = pendingByIngredient.get(ingredientId);
    if (pending) {
      // Estaba pendiente / enviando / revisar: no se llegó a descontar con certeza
      // (o se abortó). Solo devolvemos si el descuento ya había aterrizado.
      if (pending.status === 'pendiente') {
        summary.skippedPending++;
        if (rKey) markRestored(rKey); // no hay nada que devolver en el futuro
        continue;
      }
      if (pending.status === 'enviando') {
        // Revisar si el update anterior sí llegó
        try {
          const fresh = await db.entities.Ingredient.get(ingredientId);
          const current = Number(fresh?.current_stock) || 0;
          const before = pending.before || {};
          const landed = sameNumber(current, pending.target) &&
            (before.updated_date === undefined || fresh?.updated_date !== before.updated_date);
          if (!landed) {
            summary.skippedPending++;
            if (rKey) markRestored(rKey);
            continue;
          }
          // landed → seguir a devolver abajo
        } catch (err) {
          summary.failed++;
          summary.errors.push(err?.message || String(err));
          continue;
        }
      } else if (pending.status === 'revisar') {
        // No seguro: intentamos devolver igual solo si el descuento figura como aplicado
        const dKey = clientId ? deductionKey(clientId, ingredientId) : null;
        if (!dKey || !doneDeductionKeys.has(dKey)) {
          summary.skippedPending++;
          summary.errors.push(`Revisar inventario a mano: ${d.ingredient_name || ingredientId}`);
          continue;
        }
      }
    }

    try {
      const fresh = await db.entities.Ingredient.get(ingredientId);
      const current = Number(fresh?.current_stock) || 0;
      const target = current + amount;
      await db.entities.Ingredient.update(ingredientId, { current_stock: target });
      if (rKey) markRestored(rKey);
      summary.restored++;
    } catch (err) {
      if (isNotFound(err)) {
        if (rKey) markRestored(rKey);
        summary.skippedPending++;
        continue;
      }
      summary.failed++;
      summary.errors.push(err?.message || String(err));
    }
  }

  return summary;
}
