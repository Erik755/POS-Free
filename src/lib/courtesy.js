// Lógica de cortesías (valor regalado) — sin dependencias de browser.
import { ceilPeso } from './money.js';

// Valor regalado de una cortesía (lo que se habría cobrado).
// Preferimos courtesy_value; si falta (órdenes viejas), usamos subtotal.
export const getOrderCourtesyValue = (order) => {
  if (!order || order.payment_method !== 'cortesia') return 0;
  if (typeof order.courtesy_value === 'number' && !Number.isNaN(order.courtesy_value)) {
    return ceilPeso(order.courtesy_value);
  }
  return ceilPeso(order.subtotal);
};

export const summarizeCourtesy = (orders) => {
  const courtesyOrders = (orders || []).filter((o) => o && o.payment_method === 'cortesia');
  return {
    count: courtesyOrders.length,
    total: ceilPeso(courtesyOrders.reduce((sum, o) => sum + getOrderCourtesyValue(o), 0)),
  };
};

// Campos de pago al guardar una venta. Las cortesías siguen yendo como
// payment_method=efectivo + metadata (compatibilidad histórica); total/real_income
// quedan en 0 para no mezclarse con efectivo esperado; courtesy_value guarda el regalo.
// Todos los montos se guardan ya redondeados al peso (ceil).
export const buildSalePaymentFields = ({ paymentMethod, subtotal, commission, realIncome }) => {
  const isCourtesy = paymentMethod === 'cortesia';
  const safeSubtotal = ceilPeso(subtotal);
  const safeCommission = ceilPeso(commission);
  const safeReal = ceilPeso(isCourtesy ? 0 : (realIncome ?? (safeSubtotal - safeCommission)));
  return {
    total: isCourtesy ? 0 : safeSubtotal,
    payment_method: isCourtesy ? 'efectivo' : paymentMethod,
    card_commission: isCourtesy ? 0 : safeCommission,
    real_income: isCourtesy ? 0 : safeReal,
    courtesy_value: isCourtesy ? safeSubtotal : 0,
  };
};
