import React, { useEffect, useRef, useState } from 'react';
import { db } from '@/api/db';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import ProductGrid from '@/components/sale/ProductGrid';
import TicketPanel from '@/components/sale/TicketPanel';
import ExtrasDialog from '@/components/sale/ExtrasDialog';
import { Button } from '@/components/ui/button';
import { AlertTriangle } from 'lucide-react';
import { toast } from 'sonner';
import { CARD_COMMISSION_RATE, getRandomMicrocopy } from '@/lib/constants';
import { serializeOrderNotes, deserializeOrder, generateClientId } from '@/lib/utils';
import { buildSalePaymentFields } from '@/lib/courtesy';
import { ceilPeso, cardCommissionAmount } from '@/lib/money';
import { nextOrderNumber, createOrderWithUniqueNumber } from '@/lib/orderNumbers';
import { getBusinessDateKey } from '@/lib/dates';
import { fetchAllRecords } from '@/lib/fetchAll';
import { computeIngredientDeductions, enqueueDeductions, processPendingInventory, getPendingInventory, subscribePendingInventory, dismissPendingInventory } from '@/lib/inventory';

const fetchOpenShiftOrders = async () => {
  const rawOrders = await fetchAllRecords(db.entities.Order, { query: { cut_id: null }, sort: '-created_date' });
  return rawOrders.map(deserializeOrder);
};

export default function NewSale() {
  const [ticketItems, setTicketItems] = useState([]);
  const [selectedProduct, setSelectedProduct] = useState(null);
  const [showExtras, setShowExtras] = useState(false);
  const [isCheckingOut, setIsCheckingOut] = useState(false);
  const [isRetryingInventory, setIsRetryingInventory] = useState(false);
  // Descuentos de inventario pendientes (la venta SÍ quedó guardada). Se guardan
  // en el dispositivo, así que no se pierden al cambiar de pantalla o recargar.
  const [pendingInventory, setPendingInventory] = useState(() => getPendingInventory());
  const checkoutLockRef = useRef(false);
  // Último intento de cobro que falló: { clientId, signature, deductions }
  const lastAttemptRef = useRef(null);
  const queryClient = useQueryClient();

  useEffect(() => subscribePendingInventory(setPendingInventory), []);

  const { data: products = [] } = useQuery({
    queryKey: ['products', { active: true }],
    queryFn: () => fetchAllRecords(db.entities.Product, { query: { is_active: true } }),
  });

  const { data: recipes = [] } = useQuery({
    queryKey: ['recipes'],
    queryFn: () => fetchAllRecords(db.entities.Recipe),
  });

  const { data: pendingOrders = [] } = useQuery({
    queryKey: ['pendingOrders'],
    queryFn: fetchOpenShiftOrders,
  });


  const handleAddProduct = (product) => {
    setSelectedProduct(product);
    setShowExtras(true);
  };

  const handleConfirmExtras = (extras, note) => {
    const extraPrice = extras.reduce((sum, e) => sum + (e.price || 0), 0);
    const newItem = {
      product_id: selectedProduct.id,
      product_name: selectedProduct.name,
      price: selectedProduct.price + extraPrice,
      quantity: 1,
      extras: extras.map(e => e.label),
      note: note,
      base_price: selectedProduct.price,
    };

    setTicketItems(prev => {
      const existingIdx = prev.findIndex(
        i => i.product_id === newItem.product_id && 
        JSON.stringify(i.extras) === JSON.stringify(newItem.extras) &&
        i.note === newItem.note
      );
      if (existingIdx >= 0) {
        const updated = [...prev];
        updated[existingIdx] = { ...updated[existingIdx], quantity: updated[existingIdx].quantity + 1 };
        return updated;
      }
      return [...prev, newItem];
    });
    setShowExtras(false);
    setSelectedProduct(null);
  };

  const handleQuickAdd = (product) => {
    const newItem = {
      product_id: product.id,
      product_name: product.name,
      price: product.price,
      quantity: 1,
      extras: [],
      note: '',
      base_price: product.price,
    };
    setTicketItems(prev => {
      const existingIdx = prev.findIndex(
        i => i.product_id === newItem.product_id && i.extras.length === 0 && !i.note
      );
      if (existingIdx >= 0) {
        const updated = [...prev];
        updated[existingIdx] = { ...updated[existingIdx], quantity: updated[existingIdx].quantity + 1 };
        return updated;
      }
      return [...prev, newItem];
    });
  };

  const handleRemoveItem = (index) => {
    setTicketItems(prev => prev.filter((_, i) => i !== index));
  };

  const handleUpdateQuantity = (index, qty) => {
    if (qty <= 0) {
      handleRemoveItem(index);
      return;
    }
    setTicketItems(prev => prev.map((item, i) => i === index ? { ...item, quantity: qty } : item));
  };

  const retryable = pendingInventory.filter(p => p.status !== 'revisar');
  const toReview = pendingInventory.filter(p => p.status === 'revisar');

  const reportInventory = (summary, { orderNumber, manual } = {}) => {
    queryClient.invalidateQueries({ queryKey: ['ingredients'] });
    if (summary.alreadyApplied > 0) {
      toast.info(`${summary.alreadyApplied} descuento(s) de inventario ya se habían aplicado antes; no se descontaron otra vez.`, { duration: 8000 });
    }
    const failed = summary.failedEntries || [];
    if (failed.length > 0) {
      const orders = Array.from(new Set(failed.map(f => `#${f.orderNumber}`))).join(', ');
      toast.error(orderNumber !== undefined
        ? `La venta #${orderNumber} SÍ se guardó, pero falta descontar inventario (${orders}). Toca "Reintentar inventario" cuando haya conexión; no se descontará dos veces.`
        : `Aún falta descontar inventario de ${orders}. Intenta de nuevo; no se descontará dos veces.`, { duration: 10000 });
    } else if (manual) {
      toast.success('Inventario actualizado correctamente');
    }
    if (summary.review > 0) {
      toast.warning(`Hay ${summary.review} descuento(s) de inventario que no se pudieron confirmar. Revisa el aviso amarillo.`, { duration: 10000 });
    }
    return failed.length === 0;
  };

  // Anota los descuentos de la venta en la bitácora del dispositivo y luego los
  // aplica (junto con cualquier pendiente anterior). Nunca se aplica dos veces.
  const runInventory = async (clientId, deductions, orderNumber) => {
    enqueueDeductions(clientId, orderNumber, deductions || []);
    if (getPendingInventory().filter(p => p.status !== 'revisar').length === 0) return true;
    const summary = await processPendingInventory();
    return reportInventory(summary, { orderNumber });
  };

  const handleRetryInventory = async ({ auto = false } = {}) => {
    if (checkoutLockRef.current) return;
    if (getPendingInventory().filter(p => p.status !== 'revisar').length === 0) return;
    checkoutLockRef.current = true;
    setIsRetryingInventory(true);
    try {
      const summary = await processPendingInventory();
      reportInventory(summary, { manual: !auto });
    } finally {
      checkoutLockRef.current = false;
      setIsRetryingInventory(false);
    }
  };

  // Al abrir la pantalla: aplicar descuentos pendientes
  const autoRetryRef = useRef(handleRetryInventory);
  autoRetryRef.current = handleRetryInventory;
  useEffect(() => {
    autoRetryRef.current({ auto: true });
  }, []);

  // Regresa { ok: true } solo si la venta quedó guardada.
  const handleCompleteSale = async (paymentMethod, customerName) => {
    if (checkoutLockRef.current) return { ok: false }; // evita doble toque
    if (ticketItems.length === 0) return { ok: false };

    checkoutLockRef.current = true;
    setIsCheckingOut(true);
    const items = ticketItems;
    const signature = JSON.stringify({ items, paymentMethod, customerName: (customerName || '').trim() });

    try {
      // 1. Leer las órdenes del turno abierto (para el número de orden y para no duplicar)
      let openOrders;
      try {
        openOrders = await fetchOpenShiftOrders();
      } catch (error) {
        console.error(error);
        toast.error('No se pudo guardar la venta en este dispositivo. Vuelve a tocar Cobrar.', { duration: 8000 });
        return { ok: false };
      }

      // 2. Si el intento anterior dio error, revisar si de todos modos se guardó
      const prev = lastAttemptRef.current;
      if (prev) {
        const existing = openOrders.find(o => o.client_id && o.client_id === prev.clientId);
        if (existing) {
          lastAttemptRef.current = null;
          queryClient.invalidateQueries({ queryKey: ['pendingOrders'] });
          queryClient.invalidateQueries({ queryKey: ['todayOrdersReport'] });
          if (prev.signature === signature) {
            setTicketItems([]);
            toast.success(`Esta venta ya se había guardado como orden #${existing.order_number}. No se duplicó.`, { duration: 8000 });
            await runInventory(prev.clientId, prev.deductions, existing.order_number);
            return { ok: true };
          }
          toast.warning(`Ojo: el cobro anterior SÍ se guardó como orden #${existing.order_number}. Revisa en Órdenes antes de volver a cobrar.`, { duration: 10000 });
          await runInventory(prev.clientId, prev.deductions, existing.order_number);
          return { ok: false };
        }
      }

      const clientId = prev && prev.signature === signature ? prev.clientId : generateClientId();
      const subtotal = ceilPeso(items.reduce((sum, item) => sum + item.price * item.quantity, 0));
      const commission = paymentMethod === 'tarjeta' ? cardCommissionAmount(subtotal, CARD_COMMISSION_RATE) : 0;
      const realIncome = ceilPeso(subtotal - commission);
      const deductions = computeIngredientDeductions(items, recipes);
      lastAttemptRef.current = { clientId, signature, deductions };

      const buildPayload = (orderNumber) => ({
        order_number: orderNumber,
        status: 'pendiente',
        items: items.map(i => ({
          product_id: i.product_id,
          product_name: i.product_name,
          price: i.price,
          quantity: i.quantity,
          extras: i.extras,
          note: i.note,
        })),
        subtotal,
        ...buildSalePaymentFields({ paymentMethod, subtotal, commission, realIncome }),
        sale_date: getBusinessDateKey(),
        notes: serializeOrderNotes('', paymentMethod, customerName, clientId),
      });

      // 3. Guardar la orden con número único entre tablets (reintento si hay choque)
      let saved;
      try {
        saved = await createOrderWithUniqueNumber({
          fetchOpenOrders: fetchOpenShiftOrders,
          createOrder: async (n) => {
            const created = await db.entities.Order.create(buildPayload(n));
            return created || { order_number: n };
          },
          updateOrderNumber: async (id, n) => {
            if (!id) return;
            await db.entities.Order.update(id, { order_number: n });
          },
        });
      } catch (error) {
        console.error(error);
        toast.error('No se pudo guardar la venta. El ticket se conserva: vuelve a tocar Cobrar (no se duplicará).', { duration: 10000 });
        return { ok: false };
      }

      const orderNumber = saved?.order_number;

      // 4. Venta guardada: limpiar el ticket de inmediato
      lastAttemptRef.current = null;
      setTicketItems([]);
      queryClient.invalidateQueries({ queryKey: ['pendingOrders'] });
      queryClient.invalidateQueries({ queryKey: ['todayOrdersReport'] });
      toast.success(getRandomMicrocopy('sale_complete'));

      // 5. Descontar inventario (si falla, NO se vuelve a crear la orden)
      await runInventory(clientId, deductions, orderNumber);
      return { ok: true };
    } finally {
      checkoutLockRef.current = false;
      setIsCheckingOut(false);
    }
  };

  return (
    <div className="flex flex-col lg:flex-row h-full">
      <div className="flex-1 overflow-y-auto p-4">
        <div className="mb-4">
          <h2 className="font-display text-2xl font-bold text-foreground">Nueva Venta</h2>
          <p className="text-sm text-muted-foreground mt-1">Orden #{nextOrderNumber(pendingOrders)} del corte</p>
        </div>
        {retryable.length > 0 && (
          <div role="alert" data-testid="pending-inventory" className="mb-4 rounded-xl border border-amber-300 bg-amber-50 text-amber-900 px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-3">
            <div className="flex items-start gap-2 flex-1">
              <AlertTriangle className="w-5 h-5 flex-shrink-0 mt-0.5" />
              <p className="text-sm">
                Hay ventas guardadas a las que falta descontar el inventario
                ({Array.from(new Set(retryable.map(p => `#${p.orderNumber}`))).join(', ')}).
                Queda guardado en este dispositivo aunque cambies de pantalla; no se descontará dos veces.
              </p>
            </div>
            <Button size="sm" variant="outline" onClick={() => handleRetryInventory()} disabled={isRetryingInventory || isCheckingOut}>
              {isRetryingInventory ? 'Reintentando...' : 'Reintentar inventario'}
            </Button>
          </div>
        )}
        {toReview.length > 0 && (
          <div role="alert" data-testid="review-inventory" className="mb-4 rounded-xl border border-orange-300 bg-orange-50 text-orange-900 px-4 py-3 space-y-2">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-5 h-5 flex-shrink-0 mt-0.5" />
              <p className="text-sm">
                Hubo un problema al descontar y no se pudo confirmar si estos descuentos se aplicaron.
                Para no descontar dos veces <strong>no se volvieron a aplicar</strong>. Revisa la existencia en Inventariar y ajusta si hace falta:
              </p>
            </div>
            <ul className="text-sm space-y-1 pl-7">
              {toReview.map(p => (
                <li key={p.key} className="flex flex-wrap items-center gap-2">
                  <span>Venta #{p.orderNumber}: {p.amount} de {p.ingredient_name || 'ingrediente'}</span>
                  <Button size="sm" variant="ghost" className="h-7 text-xs underline" onClick={() => dismissPendingInventory(p.key)}>
                    Ya lo revisé
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <ProductGrid 
          products={products} 
          onAdd={handleAddProduct}
          onQuickAdd={handleQuickAdd}
        />
      </div>
      <TicketPanel
        items={ticketItems}
        onRemove={handleRemoveItem}
        onUpdateQuantity={handleUpdateQuantity}
        onCompleteSale={handleCompleteSale}
        isProcessing={isCheckingOut || isRetryingInventory}
      />
      {showExtras && selectedProduct && (
        <ExtrasDialog
          product={selectedProduct}
          onConfirm={handleConfirmExtras}
          onClose={() => { setShowExtras(false); setSelectedProduct(null); }}
        />
      )}
    </div>
  );
}