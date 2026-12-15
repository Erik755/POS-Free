export function nextOrderNumber(orders) {
  return (orders || []).reduce((max, o) => Math.max(max, Number(o.order_number) || 0), 0) + 1;
}

/**
 * Crea la orden y, si hay choque de número entre tablets, renumera con reintento.
 * fetchOpenOrders debe devolver órdenes del turno abierto (ya deserializadas).
 * createOrder(orderNumber) crea y regresa la orden (con id).
 * updateOrderNumber(id, n) actualiza el número.
 */
export async function createOrderWithUniqueNumber({
  fetchOpenOrders,
  createOrder,
  updateOrderNumber,
  maxAttempts = 8,
}) {
  let created = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const open = await fetchOpenOrders();
    const n = nextOrderNumber(open);
    if (!created) {
      created = await createOrder(n);
    } else {
      await updateOrderNumber(created.id, n);
      created = { ...created, order_number: n };
    }
    const again = await fetchOpenOrders();
    const same = again.filter((o) => Number(o.order_number) === Number(created.order_number));
    if (same.length <= 1) return created;
    // Conflicto: nos quedamos con el más antiguo; si el nuestro no es el primero, renumeramos
    const sorted = [...same].sort((a, b) => String(a.created_date || '').localeCompare(String(b.created_date || '')));
    if (sorted[0]?.id === created.id) {
      // Somos el primero: los demás deberían renumerarse solos; nosotros OK
      return created;
    }
  }
  return created;
}
