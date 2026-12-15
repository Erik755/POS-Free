// Limpieza de la base de datos después de descargar el Excel.
// Reglas:
//   - Solo se llama DESPUÉS de que el Excel se generó y el usuario confirmó.
//   - Se puede detener a mano (signal) para que nunca quede un diálogo atorado.

const isNotFound = (err) => err?.status === 404 || err?.response?.status === 404;
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const NOT_ATTEMPTED_STOPPED = 'No se intentó: limpieza detenida por el usuario';

/**
 * Borra de pocos en pocos. Si un registro falla, se anota y se sigue con los
 * demás. Si ya no existía, cuenta como borrado. Si se detuvo a mano, lo que falta se
 * marca como "no intentado" y se regresa.
 */
export async function deleteInBatches(entity, ids, {
  batchSize = 25,
  pauseMs = 0,
  signal = null,
  onProgress = null,
  sleep = defaultSleep,
} = {}) {
  let deleted = 0;
  const failed = [];
  let stoppedReason = null;
  for (let i = 0; i < ids.length; i += batchSize) {
    if (signal?.aborted) {
      stoppedReason = 'stopped';
    }
    if (stoppedReason) {
      const msg = NOT_ATTEMPTED_STOPPED;
      ids.slice(i).forEach(id => failed.push({ id, error: msg, notAttempted: true }));
      break;
    }
    if (i > 0 && pauseMs > 0) await sleep(pauseMs);
    const chunk = ids.slice(i, i + batchSize);
    const results = await Promise.allSettled(chunk.map(id => entity.delete(id)));
    results.forEach((r, idx) => {
      if (r.status === 'fulfilled' || isNotFound(r.reason)) deleted++;
      else {
        failed.push({ id: chunk[idx], error: r.reason?.message || String(r.reason) });
      }
    });
    onProgress?.(Math.min(i + chunk.length, ids.length), ids.length);
  }
  return { deleted, failed, stoppedReason };
}

/**
 * Borra órdenes y gastos; luego borra cada corte SOLO si todas SUS órdenes y
 * gastos se borraron. Un registro que falla detiene únicamente a su corte;
 * los demás cortes se borran normal (así la app no se queda bloqueada).
 * Si se detuvo a mano, NO se borra ningún corte más.
 */
export async function runCleanup(entities, toDelete, { signal = null, onProgress = null, batchSize, pauseMs, sleep } = {}) {
  const { orderIds, expenseIds, cutIds, orderCut = {}, expenseCut = {}, cutDates = {} } = toDelete;
  const total = orderIds.length + expenseIds.length + cutIds.length;
  let base = 0;
  const progress = (phase) => (done) => onProgress?.({ phase, done: base + done, total });
  const opts = { signal, batchSize, pauseMs, sleep };
  Object.keys(opts).forEach(k => opts[k] === undefined && delete opts[k]);

  const ordersRes = await deleteInBatches(entities.Order, orderIds, { ...opts, onProgress: progress('órdenes') });
  base += orderIds.length;
  const stopAfterOrders = ordersRes.stoppedReason;
  const expensesRes = stopAfterOrders
    ? { deleted: 0, failed: expenseIds.map(id => ({ id, error: NOT_ATTEMPTED_STOPPED, notAttempted: true })), stoppedReason: stopAfterOrders }
    : await deleteInBatches(entities.DayExpense, expenseIds, { ...opts, onProgress: progress('gastos') });
  base += expenseIds.length;

  const problems = new Map(); // cutId -> { cutId, cutDate, orders:[], expenses:[], cutFailed }
  const problemFor = (cutId) => {
    if (!problems.has(cutId)) problems.set(cutId, { cutId, cutDate: cutDates[cutId] || '', orders: [], expenses: [], cutFailed: false });
    return problems.get(cutId);
  };
  ordersRes.failed.forEach(f => problemFor(orderCut[f.id] || '?').orders.push(f.id));
  expensesRes.failed.forEach(f => problemFor(expenseCut[f.id] || '?').expenses.push(f.id));
  // Si no se sabe a qué corte pertenece un registro que falló, por seguridad no se borra ningún corte
  const unknownOwner = problems.has('?');
  const stoppedBeforeCuts = ordersRes.stoppedReason || expensesRes.stoppedReason;
  const deletableCuts = (unknownOwner || stoppedBeforeCuts) ? [] : cutIds.filter(id => !problems.has(id));
  const cutsRes = await deleteInBatches(entities.CashCut, deletableCuts, { ...opts, onProgress: progress('cortes') });
  cutsRes.failed.forEach(f => { problemFor(f.id).cutFailed = true; });
  if (stoppedBeforeCuts) {
    // Cortes que no se intentaron borrar (siguen intactos en la base)
    cutIds.forEach(id => { if (!problems.has(id)) problemFor(id).cutFailed = true; });
  }

  return {
    deleted: { orders: ordersRes.deleted, expenses: expensesRes.deleted, cuts: cutsRes.deleted },
    totals: { orders: orderIds.length, expenses: expenseIds.length, cuts: cutIds.length },
    problems: Array.from(problems.values()),
    keptCuts: cutIds.length - cutsRes.deleted,
    stoppedReason: stoppedBeforeCuts || cutsRes.stoppedReason || null,
  };
}
