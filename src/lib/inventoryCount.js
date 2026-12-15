/**
 * Validación de mediciones para Inventariar / Ajustar stock.
 * Exige recipiente y peso en cada fila; nunca permite stock 0 por peso vacío.
 */

/**
 * @param {Array<{ container_id?: string, gross_weight?: string|number }>} measurements
 * @returns {{ ok: true } | { ok: false, message: string }}
 */
export function validateAdjustMeasurements(measurements) {
  const rows = Array.isArray(measurements) ? measurements : [];
  if (rows.length === 0) {
    return {
      ok: false,
      message: 'Agrega al menos un recipiente y escribe el peso antes de ajustar el stock.',
    };
  }

  for (let i = 0; i < rows.length; i++) {
    const m = rows[i] || {};
    const rowLabel = rows.length > 1 ? ` (renglon ${i + 1})` : '';
    const hasContainer = Boolean(m.container_id && String(m.container_id).trim());
    const rawWeight = m.gross_weight;
    const weightEmpty =
      rawWeight === '' ||
      rawWeight === null ||
      rawWeight === undefined ||
      (typeof rawWeight === 'string' && rawWeight.trim() === '');

    if (!hasContainer && weightEmpty) {
      return {
        ok: false,
        message: `Faltan el recipiente y el peso${rowLabel}. Selecciona un recipiente y escribe el peso bruto antes de ajustar.`,
      };
    }
    if (!hasContainer) {
      return {
        ok: false,
        message: `Falta el recipiente${rowLabel}. Selecciona un recipiente antes de ajustar el stock.`,
      };
    }
    if (weightEmpty) {
      return {
        ok: false,
        message: `Falta el peso${rowLabel}. Escribe el peso bruto antes de ajustar. No se pondrá el inventario en 0 por un peso vacío.`,
      };
    }
    const n = Number(rawWeight);
    if (!Number.isFinite(n) || n < 0) {
      return {
        ok: false,
        message: `El peso${rowLabel} no es válido. Escribe un número (gramos) antes de ajustar el stock.`,
      };
    }
  }

  return { ok: true };
}
