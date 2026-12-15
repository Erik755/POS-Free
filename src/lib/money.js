/** Dinero limpio: evita basura de flotantes. Cobros: ceil al peso. Comisión tarjeta = 3.5%. */
export function roundCents(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function ceilPeso(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const pesos = roundCents(n);
  if (pesos <= 0) return 0;
  return Math.ceil(pesos - 1e-9);
}

export function ceilSum(values) {
  return ceilPeso((values || []).reduce((s, v) => s + (Number(v) || 0), 0));
}

/** Comisión de tarjeta (rate por defecto 3.5%) redondeada limpio y ceil al peso. */
export function cardCommissionAmount(subtotal, rate = 0.035) {
  return ceilPeso(roundCents(Number(subtotal) || 0) * (Number(rate) || 0));
}
