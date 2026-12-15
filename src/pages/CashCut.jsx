import React, { useState, useMemo, useRef } from 'react';
import { db } from '@/api/db';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Wallet, DollarSign, CreditCard, Smartphone, Gift, TrendingUp, Hash, Receipt, Plus, X, Lock, Unlock, Printer, EyeOff, FileSpreadsheet } from 'lucide-react';
import { CARD_COMMISSION_RATE, EXPENSE_CATEGORIES } from '@/lib/constants';
import { format } from 'date-fns';
import { toast } from 'sonner';
import PreviousCuts from '@/components/cash/PreviousCuts';
import { createWorkbookSpec, appendJsonSheet, downloadWorkbook as saveWorkbook } from '@/lib/excelExport';
import { deserializeOrder } from '@/lib/utils';
import { summarizeCourtesy } from '@/lib/courtesy';
import { printElementById } from '@/lib/printTicket';
import { ceilPeso, cardCommissionAmount } from '@/lib/money';
import { getBusinessDateKey, useBusinessDate, formatBusinessDateTime, businessDateKeyToDisplayDate } from '@/lib/dates';
import { fetchAllRecords } from '@/lib/fetchAll';
import { runCleanup } from '@/lib/cleanup';

export { runCleanup };

// Número de cortes cerrados antes de pedir descargar el respaldo y limpiar la base de datos.
// (Antes eran 16; desde el PR #2 son 100. Si una tablet sigue mostrando 16 es
// porque tiene la versión vieja abierta: ver aviso de "Nueva versión".)
export const MAX_CUTS_BEFORE_CLEANUP = 100;

const describeItems = (items) => (items || [])
  .map(i => `${i.quantity}x ${i.product_name}${i.extras?.length ? ` (${i.extras.join(', ')})` : ''}${i.note ? ` [${i.note}]` : ''}`)
  .join('; ');

// Arma el libro de Excel SOLO con los cortes cerrados y sus órdenes y gastos.
// Nunca incluye (ni borra) lo del turno abierto (registros sin corte).
// Se lee UNA tabla a la vez (no en paralelo) para no disparar el límite de
export async function buildCleanupExport({ onProgress = null } = {}) {
  const step = (label) => (n) => onProgress?.(`Leyendo ${label}… ${n}`);
  onProgress?.('Leyendo cortes…');
  const allCuts = await fetchAllRecords(db.entities.CashCut, { sort: 'created_date', onPage: step('cortes') });
  onProgress?.('Leyendo órdenes…');
  const rawAllOrders = await fetchAllRecords(db.entities.Order, { sort: 'created_date', onPage: step('órdenes') });
  onProgress?.('Leyendo gastos…');
  const allExpenses = await fetchAllRecords(db.entities.DayExpense, { sort: 'created_date', onPage: step('gastos') });
  onProgress?.('Armando el archivo Excel…');

  const closedCuts = allCuts.filter(c => c && c.id && c.is_closed !== false);
  const closedCutIds = new Set(closedCuts.map(c => c.id));
  // Solo órdenes y gastos que pertenecen a un corte cerrado que existe
  const orders = rawAllOrders.filter(o => o && o.id && o.cut_id && closedCutIds.has(o.cut_id)).map(deserializeOrder);
  const expenses = allExpenses.filter(e => e && e.id && e.cut_id && closedCutIds.has(e.cut_id));

  const summaryData = closedCuts.map(c => {
    const { notes: cleanNotes, transfer: parsedTransfer } = deserializeNotes(c.notes);
    return {
      'ID Corte': c.id,
      'Fecha': c.cut_date,
      'Hora de cierre': formatBusinessDateTime(c.created_date),
      'Ventas Totales': c.total_sales,
      'Ventas Efectivo': c.total_cash,
      'Efectivo Esperado': c.expected_cash,
      'Efectivo Contado': c.counted_cash,
      'Diferencia de Caja': c.cash_difference,
      'Ventas Tarjeta': c.total_card,
      'Tarjeta Contada': c.terminal_sales || 0,
      'Diferencia Tarjeta': (c.terminal_sales || 0) - (c.total_card || 0),
      'Transferencias': c.total_transfer,
      'Transferencia Contada': parsedTransfer || 0,
      'Diferencia Transferencia': (parsedTransfer || 0) - (c.total_transfer || 0),
      'Cortesías': c.total_courtesy,
      'Nro Cortesías': c.num_courtesy || 0,
      'Gastos': c.expenses,
      'Ingreso Real': c.real_income,
      'Nro Ventas': c.num_sales,
      'Cancelaciones': c.cancellations,
      'Notas': cleanNotes || ''
    };
  });

  const ordersData = orders.map(o => {
    const storedCommission = o.card_commission ?? o.commission;
    const realCommission = (typeof storedCommission === 'number' && !Number.isNaN(storedCommission))
      ? storedCommission
      : (o.payment_method === 'tarjeta' ? ceilPeso((o.total || o.subtotal || 0) * CARD_COMMISSION_RATE) : 0);
    return {
      'ID Orden': o.id,
      'Nro Orden': o.order_number,
      'Fecha Venta': o.sale_date || '',
      'Fecha': formatBusinessDateTime(o.created_date),
      'Cliente': o.customer_name || '',
      'Productos': describeItems(o.items),
      'Método Pago': o.payment_method,
      'Subtotal': o.subtotal,
      'Comisión': realCommission,
      'Total': o.total,
      'Valor Cortesía': o.payment_method === 'cortesia' ? (o.courtesy_value ?? o.subtotal ?? 0) : 0,
      'Estado': o.status,
      'ID Corte': o.cut_id
    };
  });

  const expensesData = expenses.map(e => ({
    'ID Gasto': e.id,
    'Fecha': e.expense_date,
    'Descripción': e.description,
    'Monto': e.amount,
    'Categoría': e.category,
    'ID Corte': e.cut_id
  }));

  const wb = createWorkbookSpec();
  appendJsonSheet(wb, summaryData, 'Resumen Cortes');
  appendJsonSheet(wb, ordersData, 'Órdenes');
  appendJsonSheet(wb, expensesData, 'Gastos');

  // Doble verificación: el archivo debe traer exactamente lo que se va a borrar
  if (summaryData.length !== closedCuts.length || ordersData.length !== orders.length || expensesData.length !== expenses.length) {
    throw new Error('El archivo no quedó completo');
  }

  return {
    wb,
    toDelete: {
      orderIds: orders.map(o => o.id),
      expenseIds: expenses.map(e => e.id),
      cutIds: closedCuts.map(c => c.id),
      // A qué corte pertenece cada orden/gasto (si uno falla, solo se detiene SU corte)
      orderCut: Object.fromEntries(orders.map(o => [o.id, o.cut_id])),
      expenseCut: Object.fromEntries(expenses.map(e => [e.id, e.cut_id])),
      cutDates: Object.fromEntries(closedCuts.map(c => [c.id, c.cut_date || ''])),
    },
  };
}

export const serializeNotes = (userNotes, transferVal) => {
  return `${userNotes || ''}\n[METADATA:transfer=${transferVal || 0}]`.trim();
};

export const deserializeNotes = (dbNotes) => {
  if (!dbNotes) return { notes: '', transfer: 0 };
  const match = dbNotes.match(/\[METADATA:transfer=([\d.]+)\]/);
  if (match) {
    const transfer = parseFloat(match[1]) || 0;
    const notes = dbNotes.replace(/\[METADATA:transfer=[\d.]+\]/, '').trim();
    return { notes, transfer };
  }
  return { notes: dbNotes, transfer: 0 };
};

export default function CashCut() {
  const queryClient = useQueryClient();
  // Fecha del negocio (hora de México), se actualiza sola a medianoche
  const today = useBusinessDate();
  const [countedCash, setCountedCash] = useState('');
  const [countedCard, setCountedCard] = useState('');
  const [countedTransfer, setCountedTransfer] = useState('');
  const [notes, setNotes] = useState('');
  const [showExpense, setShowExpense] = useState(false);
  const [expenseForm, setExpenseForm] = useState({ description: '', amount: '', category: 'otro', expense_date: today });

  // Nuevos estados para seguridad y flujo
  const [isRevealed, setIsRevealed] = useState(true);
  const [lastSavedCut, setLastSavedCut] = useState(null);
  const [isCleaning, setIsCleaning] = useState(false);
  // Respaldo generado y en espera de confirmación: { filename, wb, toDelete }
  const [pendingCleanup, setPendingCleanup] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);
  // Resultado de la última limpieza con registros que no se pudieron borrar
  const [cleanupReport, setCleanupReport] = useState(null);
  // Progreso visible (generar Excel / borrar) y último error de exportación
  const [cleanupProgress, setCleanupProgress] = useState('');
  const [exportError, setExportError] = useState('');
  const abortRef = useRef(null);

  // El corte cuenta todo lo pendiente de cortar (cut_id vacío), sin importar el día
  const { data: orders = [] } = useQuery({
    queryKey: ['pendingOrders'],
    queryFn: async () => {
      const rawOrders = await fetchAllRecords(db.entities.Order, { query: { cut_id: null }, sort: '-created_date' });
      return rawOrders.map(deserializeOrder);
    },
  });

  const { data: expenses = [] } = useQuery({
    queryKey: ['pendingExpenses'],
    queryFn: () => fetchAllRecords(db.entities.DayExpense, { query: { cut_id: null } }),
  });

  const { data: todayCuts = [] } = useQuery({
    queryKey: ['allCuts'],
    queryFn: () => fetchAllRecords(db.entities.CashCut, { sort: '-created_date' }),
  });

  // Solo lo que aún NO pertenece a un corte cerrado
  const pendingOrders = orders.filter(o => !o.cut_id);
  const pendingExpenses = expenses.filter(e => !e.cut_id);
  const activeOrders = pendingOrders.filter(o => o.status !== 'cancelada');
  const cancelledOrders = pendingOrders.filter(o => o.status === 'cancelada');

  const createExpenseMutation = useMutation({
    mutationFn: (data) => db.entities.DayExpense.create(data),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['pendingExpenses'] }); setShowExpense(false); toast.success('Gasto registrado'); },
  });

  const saveCutMutation = useMutation({
    mutationFn: async (data) => {
      // Cierre con rollback: si falla a mitad, se desmarca y se borra el corte
      // para que esas órdenes no queden ni "cobradas dos veces" ni huérfanas.
      const cut = await db.entities.CashCut.create({ ...data, is_closed: false });
      const markedOrderIds = [];
      const markedExpenseIds = [];
      try {
        for (const o of pendingOrders) {
          await db.entities.Order.update(o.id, { cut_id: cut.id });
          markedOrderIds.push(o.id);
        }
        for (const e of pendingExpenses) {
          await db.entities.DayExpense.update(e.id, { cut_id: cut.id });
          markedExpenseIds.push(e.id);
        }
        const closed = await db.entities.CashCut.update(cut.id, { is_closed: true });
        return { ...cut, ...closed, is_closed: true };
      } catch (err) {
        for (const id of markedOrderIds) {
          try { await db.entities.Order.update(id, { cut_id: null }); } catch (_) { /* noop */ }
        }
        for (const id of markedExpenseIds) {
          try { await db.entities.DayExpense.update(id, { cut_id: null }); } catch (_) { /* noop */ }
        }
        try { await db.entities.CashCut.delete(cut.id); } catch (_) { /* noop */ }
        throw err;
      }
    },
    onSuccess: (cut) => {
      queryClient.invalidateQueries({ queryKey: ['pendingOrders'] });
      queryClient.invalidateQueries({ queryKey: ['pendingExpenses'] });
      queryClient.invalidateQueries({ queryKey: ['allCuts'] });
      queryClient.invalidateQueries({ queryKey: ['todayOrdersReport'] });
      setCountedCash('');
      setCountedCard('');
      setCountedTransfer('');
      setNotes('');
      setLastSavedCut(cut);
      setIsRevealed(false);
      toast.success('Corte cerrado. Las nuevas ventas iniciarán otro corte.');
    },
    onError: (err) => {
      console.error(err);
      const why = ' Inténtalo de nuevo.';
      toast.error(`No se pudo cerrar el corte. No se marcó nada a medias: las ventas siguen en el turno abierto.${why} Inténtalo de nuevo.`, { duration: 10000 });
    },
  });

  const stats = useMemo(() => {
    const totalSales = ceilPeso(activeOrders.reduce((s, o) => s + (o.total || 0), 0));
    const totalCash = ceilPeso(activeOrders.filter(o => o.payment_method === 'efectivo').reduce((s, o) => s + (o.total || 0), 0));
    const totalCard = ceilPeso(activeOrders.filter(o => o.payment_method === 'tarjeta').reduce((s, o) => s + (o.total || 0), 0));
    const totalTransfer = ceilPeso(activeOrders.filter(o => o.payment_method === 'transferencia').reduce((s, o) => s + (o.total || 0), 0));
    // Cortesías: contar y sumar valor regalado (courtesy_value / subtotal). No entran al efectivo esperado.
    const { count: numCourtesy, total: totalCourtesy } = summarizeCourtesy(activeOrders);
    const cardCommissions = cardCommissionAmount(totalCard, CARD_COMMISSION_RATE);
    const totalExpenses = ceilPeso(pendingExpenses.reduce((s, e) => s + (e.amount || 0), 0));
    const realIncome = ceilPeso(totalSales - cardCommissions - totalExpenses);
    const avgTicket = activeOrders.length > 0 ? ceilPeso(totalSales / activeOrders.length) : 0;
    const expectedCash = ceilPeso(totalCash - totalExpenses);
    
    const countedCashVal = parseFloat(countedCash) || 0;
    const countedCardVal = parseFloat(countedCard) || 0;
    const countedTransferVal = parseFloat(countedTransfer) || 0;
    
    const cashDiff = countedCashVal - expectedCash;
    const cardDiff = countedCardVal - totalCard;
    const transferDiff = countedTransferVal - totalTransfer;

    return { 
      totalSales, totalCash, totalCard, totalTransfer, totalCourtesy, numCourtesy,
      cardCommissions, realIncome, avgTicket, numSales: activeOrders.length, 
      cancellations: cancelledOrders.length, totalExpenses, expectedCash, 
      countedCashVal, countedCardVal, countedTransferVal,
      cashDiff, cardDiff, transferDiff
    };
  }, [activeOrders, cancelledOrders, pendingExpenses, countedCash, countedCard, countedTransfer]);

  const handleSaveCut = async () => {
    if (!window.confirm('¿Estás seguro de que deseas cerrar el corte de caja? Esta acción asociará todas las órdenes y gastos pendientes a este corte de forma irreversible.')) {
      return;
    }
    const serializedNotes = serializeNotes(notes, stats.countedTransferVal);
    const data = {
      cut_date: getBusinessDateKey(),
      total_sales: stats.totalSales,
      total_cash: stats.totalCash,
      total_card: stats.totalCard,
      total_transfer: stats.totalTransfer,
      total_courtesy: stats.totalCourtesy,
      num_courtesy: stats.numCourtesy,
      card_commissions: stats.cardCommissions,
      real_income: stats.realIncome,
      num_sales: stats.numSales,
      avg_ticket: stats.avgTicket,
      cancellations: stats.cancellations,
      expenses: stats.totalExpenses,
      expected_cash: stats.expectedCash,
      counted_cash: stats.countedCashVal,
      terminal_sales: stats.countedCardVal,
      cash_difference: stats.cashDiff,
      notes: serializedNotes,
      is_closed: true,
    };
    try {
      await saveCutMutation.mutateAsync(data);
    } catch (_) { /* el aviso lo muestra onError; se puede reintentar */ }
  };

  const downloadWorkbook = (wb, filename) => saveWorkbook(wb, filename);

  // Paso 1: generar y descargar el Excel. NO borra nada.
  const handleExportExcelAndClean = async () => {
    if (isCleaning || pendingCleanup) return;
    if (!window.confirm('Se generará un archivo Excel con los cortes YA CERRADOS (con sus órdenes y gastos).\n\nLas ventas del turno abierto (sin corte) NO se tocan.\n\nNo se borrará nada hasta que confirmes que ya tienes el archivo. ¿Deseas continuar?')) {
      return;
    }

    setIsCleaning(true);
    setExportError('');
    setCleanupProgress('Preparando respaldo…');
    const loadingId = toast.loading('Generando reporte Excel...');
    try {
      const { wb, toDelete } = await buildCleanupExport({ onProgress: setCleanupProgress });
      if (toDelete.cutIds.length === 0) {
        toast.dismiss(loadingId);
        toast.info('No hay cortes cerrados para respaldar. No se borró nada.');
        return;
      }
      const filename = `POS-Free-Reporte-Mensual-${getBusinessDateKey()}.xlsx`;
      await downloadWorkbook(wb, filename);
      toast.dismiss(loadingId);
      setPendingCleanup({ filename, wb, toDelete });
    } catch (error) {
      console.error(error);
      toast.dismiss(loadingId);
      const msg = `No se pudo generar el archivo Excel. NO se borró nada. ${(error?.message || "")}`;
      setExportError(msg);
      toast.error(msg, { duration: 10000 });
    } finally {
      setIsCleaning(false);
      setCleanupProgress('');
    }
  };

  const handleDownloadAgain = async () => {
    if (!pendingCleanup) return;
    try {
      await downloadWorkbook(pendingCleanup.wb, pendingCleanup.filename);
      toast.success('Descarga iniciada de nuevo');
    } catch (error) {
      console.error(error);
      toast.error('No se pudo descargar el archivo. NO se borró nada. ' + (error?.message || ''));
    }
  };

  const handleCancelCleanup = () => {
    if (isDeleting) return;
    setPendingCleanup(null);
    toast.info('Limpieza cancelada. No se borró nada.');
  };

  // Paso 2: solo después de que el usuario confirma que ve el archivo.
  // Borra EXACTAMENTE lo que va dentro del Excel (nunca el turno abierto).
  const handleConfirmCleanup = async () => {
    if (!pendingCleanup || isDeleting) return;
    setIsDeleting(true);
    setCleanupReport(null);
    const controller = new AbortController();
    abortRef.current = controller;
    setCleanupProgress('Borrando…');
    const loadingId = toast.loading('Liberando espacio en la base de datos...');
    try {
      const report = await runCleanup(db.entities, pendingCleanup.toDelete, {
        signal: controller.signal,
        onProgress: ({ phase, done, total }) => setCleanupProgress(`Borrando ${phase}… ${done} / ${total}`),
      });
      toast.dismiss(loadingId);
      if (report.problems.length > 0) {
        setCleanupReport(report);
        const why = report.stoppedReason === 'stopped'
            ? 'Detuviste la limpieza.'
            : 'Algún registro no se pudo borrar.';
        toast.warning(`Se borraron ${report.deleted.cuts} de ${report.totals.cuts} cortes. ${why} Lo que falta sigue intacto y ya está en tu archivo. Puedes seguir usando la caja y reintentar en 1–2 minutos.`, { duration: 12000 });
      } else {
        toast.success('Base de datos limpiada con éxito.');
      }
      setPendingCleanup(null);
    } catch (error) {
      console.error(error);
      toast.dismiss(loadingId);
      toast.error('Ocurrió un error al limpiar. Lo que no se borró sigue intacto. ' + (error?.message || ""), { duration: 10000 });
      // Se cierra el diálogo para no dejar la app atorada; se puede reintentar.
      setPendingCleanup(null);
    } finally {
      abortRef.current = null;
      setCleanupProgress('');
      setIsDeleting(false);
      queryClient.invalidateQueries({ queryKey: ['pendingOrders'] });
      queryClient.invalidateQueries({ queryKey: ['pendingExpenses'] });
      queryClient.invalidateQueries({ queryKey: ['allCuts'] });
      queryClient.invalidateQueries({ queryKey: ['todayOrdersReport'] });
    }
  };

  const handleStopCleanup = () => {
    if (abortRef.current) {
      abortRef.current.abort();
      setCleanupProgress('Deteniendo… (termina el lote actual)');
    }
  };


  const handleSaveExpense = async () => {
    if (!expenseForm.description || !expenseForm.amount) { toast.error('Completa los campos'); return; }
    const amount = parseFloat(expenseForm.amount);
    if (isNaN(amount) || amount <= 0) { toast.error('El monto del gasto debe ser mayor a 0'); return; }
    const expenseDate = getBusinessDateKey();
    await createExpenseMutation.mutateAsync({ ...expenseForm, amount, expense_date: expenseDate });
    setExpenseForm({ description: '', amount: '', category: 'otro', expense_date: expenseDate });
  };

  const StatCard = ({ icon: Icon, label, value, color = 'text-foreground', sub }) => (
    <Card className="p-4">
      <div className="flex items-center gap-2 mb-1">
        <Icon className={`w-4 h-4 ${color}`} />
        <span className="text-xs text-muted-foreground">{label}</span>
      </div>
      <p className={`font-display font-bold text-xl ${color}`}>{value}</p>
      {sub && <p className="text-xs text-muted-foreground mt-0.5">{sub}</p>}
    </Card>
  );

  const cleanupDialog = pendingCleanup && (
    <Dialog open onOpenChange={(open) => { if (!open) handleCancelCleanup(); }}>
      <DialogContent className="sm:max-w-md" data-testid="cleanup-confirm-dialog">
        <DialogHeader>
          <DialogTitle className="font-display">¿Ya tienes el archivo en tu dispositivo?</DialogTitle>
          <DialogDescription>
            Todavía NO se ha borrado nada.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <p>Se generó el archivo:</p>
          <p className="font-mono text-xs bg-secondary/60 rounded-lg px-3 py-2 break-all" data-testid="cleanup-filename">{pendingCleanup.filename}</p>
          <p className="text-muted-foreground">
            Contiene {pendingCleanup.toDelete.cutIds.length} corte(s) cerrado(s), {pendingCleanup.toDelete.orderIds.length} orden(es) y {pendingCleanup.toDelete.expenseIds.length} gasto(s).
            Esto es exactamente lo que se borrará. Las ventas del turno abierto no se tocan.
          </p>
          <p className="font-semibold">Abre la carpeta de Descargas de tu dispositivo y verifica que el archivo esté ahí antes de borrar. Si no lo ves, toca «Descargar de nuevo».</p>
          {isDeleting && (
            <p className="text-xs bg-amber-50 border border-amber-200 text-amber-900 rounded-lg px-3 py-2" data-testid="cleanup-progress" role="status">
              {cleanupProgress || 'Borrando…'} Puedes detenerlo: lo que falte queda intacto.
            </p>
          )}
        </div>
        <DialogFooter className="gap-2 sm:gap-0 flex-col sm:flex-row">
          {isDeleting
            ? <Button variant="outline" onClick={handleStopCleanup} data-testid="cleanup-stop">Detener</Button>
            : <Button variant="outline" onClick={handleCancelCleanup}>Cancelar</Button>}
          <Button variant="outline" onClick={handleDownloadAgain} disabled={isDeleting}>Descargar de nuevo</Button>
          <Button onClick={handleConfirmCleanup} disabled={isDeleting} className="bg-destructive hover:bg-destructive/90 text-destructive-foreground">
            {isDeleting ? 'Borrando...' : 'Ya tengo el archivo, borrar'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  const cleanupReportCard = cleanupReport && (
    <Card className="p-4 border-amber-300 bg-amber-50 text-amber-900 space-y-2 text-sm text-left" data-testid="cleanup-report" role="alert">
      <p className="font-semibold">
        Limpieza parcial: se borraron {cleanupReport.deleted.cuts} de {cleanupReport.totals.cuts} cortes, {cleanupReport.deleted.orders} de {cleanupReport.totals.orders} órdenes y {cleanupReport.deleted.expenses} de {cleanupReport.totals.expenses} gastos.
      </p>
            {cleanupReport.stoppedReason === 'stopped' && (
        <p className="font-medium">Detuviste la limpieza. Puedes reintentarla cuando quieras.</p>
      )}
      <p>Estos cortes NO se borraron (siguen en la base y también están en tu archivo Excel). Puedes volver a intentar la limpieza más tarde:</p>
      <ul className="list-disc pl-5 space-y-0.5 text-xs break-all max-h-48 overflow-auto">
        {cleanupReport.problems.slice(0, 30).map(p => (
          <li key={p.cutId}>
            {p.cutId === '?' ? 'Registros sin corte identificado' : `Corte del ${p.cutDate || 'sin fecha'} (${String(p.cutId).slice(0, 8)}…)`}:
            {p.orders.length > 0 && ` ${p.orders.length} orden(es) sin borrar`}
            {p.expenses.length > 0 && ` ${p.expenses.length} gasto(s) sin borrar`}
            {p.cutFailed && ' el corte sigue en la base'}
          </li>
        ))}
        {cleanupReport.problems.length > 30 && <li>… y {cleanupReport.problems.length - 30} corte(s) más</li>}
      </ul>
      <div className="flex gap-2 flex-wrap">
        <Button size="sm" onClick={() => { setCleanupReport(null); handleExportExcelAndClean(); }} disabled={isCleaning || !!pendingCleanup}>Reintentar limpieza</Button>
        <Button size="sm" variant="outline" onClick={() => setCleanupReport(null)}>Cerrar aviso</Button>
      </div>
    </Card>
  );

  const exportStatusCard = (isCleaning || exportError) && (
    <Card className={`p-3 text-sm text-left ${exportError ? 'border-destructive/40 bg-destructive/5' : 'border-primary/30 bg-primary/5'}`} role="status" data-testid="export-status">
      {isCleaning
        ? <p>{cleanupProgress || 'Generando archivo…'}</p>
        : (
          <div className="space-y-2">
            <p className="text-destructive font-medium">{exportError}</p>
            <div className="flex gap-2 flex-wrap">
              <Button size="sm" onClick={handleExportExcelAndClean}>Reintentar</Button>
              <Button size="sm" variant="outline" onClick={() => setExportError('')}>Cerrar aviso</Button>
            </div>
          </div>
        )}
    </Card>
  );

  // 1. Pantalla de Bloqueo por Límite de cortes del ciclo
  if (todayCuts.length >= MAX_CUTS_BEFORE_CLEANUP) {
    return (
      <div className="p-4 space-y-6 max-w-md mx-auto min-h-[60vh] flex flex-col justify-center">
        {cleanupDialog}
        {cleanupReportCard}
        {exportStatusCard}
        <Card className="p-6 border-destructive bg-destructive/5 text-center space-y-4 shadow-sm">
          <div className="w-14 h-14 rounded-full bg-destructive/10 flex items-center justify-center mx-auto">
            <FileSpreadsheet className="w-8 h-8 text-destructive" />
          </div>
          <h2 className="font-display text-xl font-bold text-destructive">Límite de {MAX_CUTS_BEFORE_CLEANUP} cortes alcanzado</h2>
          <p className="text-sm text-muted-foreground">
            Ya hay {todayCuts.length} cortes cerrados guardados (el límite es {MAX_CUTS_BEFORE_CLEANUP}). Para mantener el sistema rápido, descarga el respaldo en Excel y limpia la base de datos para continuar.
            Primero se descarga el archivo; no se borra nada hasta que confirmes que ya lo tienes.
          </p>
          <Button 
            onClick={handleExportExcelAndClean} 
            disabled={isCleaning || !!pendingCleanup} 
            className="w-full bg-destructive hover:bg-destructive/90 text-destructive-foreground font-semibold py-6"
          >
            {isCleaning ? 'Generando archivo...' : 'Descargar Excel y Limpiar BD'}
          </Button>
        </Card>
      </div>
    );
  }

  // 2. Pantalla de Tira de Venta (Reporte Post-Corte)
  if (lastSavedCut) {
    const { notes: cleanNotes, transfer: parsedTransfer } = deserializeNotes(lastSavedCut.notes);
    const countedCardVal = lastSavedCut.terminal_sales || lastSavedCut.counted_card || 0;

    return (
      <div className="p-4 space-y-6 max-w-md mx-auto">
        <Card className="p-6 bg-card border shadow-md space-y-6 font-mono text-sm relative overflow-hidden" id="ticket-cierre">
          {/* Header */}
          <div className="text-center space-y-1 pb-4 border-b border-dashed flex flex-col items-center">
            <div className="w-12 h-12 rounded-full bg-primary text-primary-foreground flex items-center justify-center font-display font-bold mb-2">PF</div>
            <h2 className="font-display text-lg font-bold tracking-wider">POS-Free</h2>
            <p className="text-xs text-muted-foreground">REPORTE DE CIERRE DE CAJA</p>
            <p className="text-[10px] text-muted-foreground mt-1">Fecha: {lastSavedCut.cut_date}</p>
            <p className="text-[10px] text-muted-foreground">ID: {lastSavedCut.id.slice(0, 8)}...</p>
          </div>

          {/* Ventas */}
          <div className="space-y-2 py-2 border-b border-dashed">
            <div className="flex justify-between font-bold">
              <span>VENTAS TOTALES</span>
              <span>${(lastSavedCut.total_sales || 0).toFixed(2)}</span>
            </div>
            <div className="pl-3 space-y-1 text-xs text-muted-foreground">
              <div className="flex justify-between">
                <span>Efectivo:</span>
                <span>${(lastSavedCut.total_cash || 0).toFixed(2)}</span>
              </div>
              <div className="flex justify-between">
                <span>Tarjeta (Sistema):</span>
                <span>${(lastSavedCut.total_card || 0).toFixed(2)}</span>
              </div>
              <div className="flex justify-between">
                <span>Transferencias:</span>
                <span>${(lastSavedCut.total_transfer || 0).toFixed(2)}</span>
              </div>
              <div className="flex justify-between">
                <span>Cortesías{lastSavedCut.num_courtesy ? ` (${lastSavedCut.num_courtesy})` : ''}:</span>
                <span>${(lastSavedCut.total_courtesy || 0).toFixed(2)}</span>
              </div>
              {(lastSavedCut.cancellations || 0) > 0 && (
                <div className="pt-1 text-[10px] text-muted-foreground">
                  Cancelaciones: {lastSavedCut.cancellations}. No entran a ventas ni efectivo; inventario devuelto.
                </div>
              )}
            </div>
          </div>

          {/* Conciliación Efectivo */}
          <div className="space-y-1 py-2 border-b border-dashed text-xs">
            <div className="flex justify-between font-bold text-sm">
              <span>EFECTIVO</span>
              <span>Efectivo Contado: ${(lastSavedCut.counted_cash || 0).toFixed(2)}</span>
            </div>
            <div className="pl-3 space-y-0.5 text-muted-foreground text-[11px]">
              <div className="flex justify-between">
                <span>Esperado en caja:</span>
                <span>${(lastSavedCut.expected_cash || 0).toFixed(2)}</span>
              </div>
              <div className="flex justify-between text-destructive">
                <span>Gastos del Turno:</span>
                <span>-${(lastSavedCut.expenses || 0).toFixed(2)}</span>
              </div>
              <div className="flex justify-between font-bold text-foreground">
                <span>Diferencia Efectivo:</span>
                <span className={lastSavedCut.cash_difference >= 0 ? 'text-emerald-600' : 'text-red-600'}>
                  {lastSavedCut.cash_difference >= 0 ? '+' : ''}${(lastSavedCut.cash_difference || 0).toFixed(2)}
                </span>
              </div>
            </div>
          </div>

          {/* Conciliación Tarjeta */}
          <div className="space-y-1 py-2 border-b border-dashed text-xs">
            <div className="flex justify-between font-bold text-sm">
              <span>TARJETA</span>
              <span>Cobrado en Terminal: ${countedCardVal.toFixed(2)}</span>
            </div>
            <div className="pl-3 space-y-0.5 text-muted-foreground text-[11px]">
              <div className="flex justify-between">
                <span>Esperada (Sistema):</span>
                <span>${(lastSavedCut.total_card || 0).toFixed(2)}</span>
              </div>
              <div className="flex justify-between font-bold text-foreground">
                <span>Diferencia Tarjeta:</span>
                <span className={(countedCardVal - (lastSavedCut.total_card || 0)) >= 0 ? 'text-emerald-600' : 'text-red-600'}>
                  {(countedCardVal - (lastSavedCut.total_card || 0)) >= 0 ? '+' : ''}${(countedCardVal - (lastSavedCut.total_card || 0)).toFixed(2)}
                </span>
              </div>
            </div>
          </div>

          {/* Conciliación Transferencias */}
          <div className="space-y-1 py-2 border-b border-dashed text-xs">
            <div className="flex justify-between font-bold text-sm">
              <span>TRANSFERENCIAS</span>
              <span>Transferencia Bancaria: ${parsedTransfer.toFixed(2)}</span>
            </div>
            <div className="pl-3 space-y-0.5 text-muted-foreground text-[11px]">
              <div className="flex justify-between">
                <span>Esperadas (Sistema):</span>
                <span>${(lastSavedCut.total_transfer || 0).toFixed(2)}</span>
              </div>
              <div className="flex justify-between font-bold text-foreground">
                <span>Diferencia Transferencia:</span>
                <span className={(parsedTransfer - (lastSavedCut.total_transfer || 0)) >= 0 ? 'text-emerald-600' : 'text-red-600'}>
                  {(parsedTransfer - (lastSavedCut.total_transfer || 0)) >= 0 ? '+' : ''}${(parsedTransfer - (lastSavedCut.total_transfer || 0)).toFixed(2)}
                </span>
              </div>
            </div>
          </div>

          {/* Ingreso Real */}
          <div className="space-y-2 py-2 border-b border-dashed text-xs text-muted-foreground">
            <div className="flex justify-between">
              <span>Comisiones Tarjeta:</span>
              <span>-${(lastSavedCut.card_commissions || 0).toFixed(2)}</span>
            </div>
            <div className="flex justify-between font-bold text-sm text-foreground pt-1">
              <span>INGRESO REAL:</span>
              <span>${(lastSavedCut.real_income || 0).toFixed(2)}</span>
            </div>
          </div>

          {/* Notas */}
          {cleanNotes && (
            <div className="space-y-1 text-xs py-2 border-b border-dashed">
              <p className="font-bold">NOTAS:</p>
              <p className="italic text-muted-foreground whitespace-pre-wrap">{cleanNotes}</p>
            </div>
          )}

          {/* Footer */}
          <div className="text-center text-[10px] text-muted-foreground pt-4">
            <p>Reporte generado con éxito</p>
            <p>POS-Free</p>
          </div>
        </Card>

        {/* Acciones */}
        <div className="flex gap-2">
          <Button 
            onClick={() => printElementById('ticket-cierre', 'Corte de caja')} 
            className="flex-1 bg-secondary text-secondary-foreground hover:bg-secondary/80 border"
          >
            <Printer className="w-4 h-4 mr-2" /> Imprimir
          </Button>
          <Button 
            onClick={() => setLastSavedCut(null)} 
            className="flex-1 bg-primary text-primary-foreground hover:bg-primary/95"
          >
            Iniciar Nuevo Turno
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 space-y-6 max-w-4xl mx-auto">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-display text-2xl font-bold">Corte de Caja</h2>
          <p className="text-sm text-muted-foreground mt-1">{format(businessDateKeyToDisplayDate(today), "EEEE d 'de' MMMM, yyyy")}</p>
        </div>
        {todayCuts.length > 0 && <span className="text-xs bg-emerald-100 text-emerald-700 px-3 py-1 rounded-full font-medium">{todayCuts.length} / {MAX_CUTS_BEFORE_CLEANUP} cortes en el ciclo</span>}
      </div>

      <div className="bg-primary/5 border border-primary/20 rounded-xl px-4 py-2 text-sm text-muted-foreground">
        Mostrando <span className="font-bold text-primary">{stats.numSales}</span> venta{stats.numSales !== 1 ? 's' : ''} pendiente{stats.numSales !== 1 ? 's' : ''} de cortar (corte actual).
      </div>

      {/* Stats grid */}
      <div className="relative">
        {!isRevealed && (
          <div className="absolute inset-0 bg-background/60 backdrop-blur-[6px] z-10 rounded-2xl flex flex-col items-center justify-center border border-border p-6 text-center space-y-3">
            <Lock className="w-8 h-8 text-muted-foreground" />
            <div>
              <p className="font-display font-semibold text-sm">Datos de venta protegidos</p>
              <p className="text-xs text-muted-foreground max-w-xs mt-0.5">Se requiere autorización para visualizar las ventas, ingresos y conciliación de este turno en tiempo real.</p>
            </div>
            <Button size="sm" variant="outline" onClick={() => setIsRevealed(true)} className="text-xs">
              <Unlock className="w-3.5 h-3.5 mr-1" /> Revelar Datos
            </Button>
          </div>
        )}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
          <StatCard icon={DollarSign} label="Total vendido" value={isRevealed ? `$${stats.totalSales.toFixed(0)}` : "$***"} color="text-primary" />
          <StatCard icon={Wallet} label="Efectivo" value={isRevealed ? `$${stats.totalCash.toFixed(0)}` : "$***"} />
          <StatCard icon={CreditCard} label="Tarjeta" value={isRevealed ? `$${stats.totalCard.toFixed(0)}` : "$***"} sub={isRevealed ? `Comisión: $${stats.cardCommissions.toFixed(2)}` : "Comisión: $***"} />
          <StatCard icon={Smartphone} label="Transferencia" value={isRevealed ? `$${stats.totalTransfer.toFixed(0)}` : "$***"} />
          <StatCard
            icon={Gift}
            label="Cortesías"
            value={isRevealed ? `$${stats.totalCourtesy.toFixed(0)}` : "$***"}
            sub={isRevealed ? `${stats.numCourtesy} ${stats.numCourtesy === 1 ? 'cortesía' : 'cortesías'}` : "*** cortesías"}
          />
          <StatCard icon={TrendingUp} label="Ingreso real" value={isRevealed ? `$${stats.realIncome.toFixed(0)}` : "$***"} color="text-emerald-600" />
          <StatCard icon={Hash} label="Ventas" value={isRevealed ? stats.numSales : "***"} sub={isRevealed ? `Ticket prom: $${stats.avgTicket.toFixed(0)}` : "Ticket prom: $***"} />
          <StatCard icon={X} label="Cancelaciones" value={isRevealed ? stats.cancellations : "***"} color="text-destructive" />
        </div>
        {isRevealed && stats.cancellations > 0 && (
          <p className="mt-3 text-xs text-muted-foreground bg-secondary/50 border border-border rounded-xl px-3 py-2" data-testid="cancelaciones-nota">
            <span className="font-semibold text-foreground">Cancelaciones:</span> no se suman a las ventas ni al efectivo esperado.
            El inventario de esas órdenes se devolvió (no quedó descontado).
          </p>
        )}
      </div>

      {/* Expenses */}
      <Card className="p-4 space-y-3 relative overflow-hidden">
        <div className="flex items-center justify-between">
          <h3 className="font-display font-bold">Gastos del corte</h3>
          <Button size="sm" variant="outline" onClick={() => setShowExpense(true)}>
            <Plus className="w-3 h-3 mr-1" /> Gasto
          </Button>
        </div>
        
        {!isRevealed ? (
          <div className="flex flex-col items-center justify-center py-4 text-center space-y-1">
            <EyeOff className="w-5 h-5 text-muted-foreground" />
            <p className="text-xs text-muted-foreground font-semibold">Detalle de gastos oculto</p>
            <p className="text-[10px] text-muted-foreground">Gastos en este turno: {pendingExpenses.length} registrados</p>
          </div>
        ) : (
          pendingExpenses.length === 0 ? (
            <p className="text-sm text-muted-foreground">Sin gastos registrados</p>
          ) : (
            <div className="space-y-2">
              {pendingExpenses.map(e => (
                <div key={e.id} className="flex items-center justify-between text-sm bg-secondary/50 rounded-lg px-3 py-2">
                  <span>{e.description}</span>
                  <span className="font-bold text-destructive">-${(e.amount || 0).toFixed(0)}</span>
                </div>
              ))}
              <div className="flex justify-between font-bold text-sm pt-2 border-t border-border">
                <span>Total gastos</span>
                <span className="text-destructive">-${stats.totalExpenses.toFixed(0)}</span>
              </div>
            </div>
          )
        )}
      </Card>

      {/* Cash count */}
      <Card className="p-4 space-y-4">
        <h3 className="font-display font-bold">Conteo de Efectivo, Tarjetas y Transferencias</h3>
        
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <Label className="text-xs">Efectivo contado ($)</Label>
            <Input type="number" value={countedCash} onChange={(e) => setCountedCash(e.target.value)} placeholder="0.00" className="mt-1 font-display font-bold" />
          </div>
          <div>
            <Label className="text-xs">Cobrado en Terminal ($)</Label>
            <Input type="number" value={countedCard} onChange={(e) => setCountedCard(e.target.value)} placeholder="0.00" className="mt-1 font-display font-bold" />
          </div>
          <div>
            <Label className="text-xs">Transferencia bancaria ($)</Label>
            <Input type="number" value={countedTransfer} onChange={(e) => setCountedTransfer(e.target.value)} placeholder="0.00" className="mt-1 font-display font-bold" />
          </div>
        </div>

        {/* Comparativa para administrador si se revelan los datos */}
        {isRevealed && (
          <div className="border border-dashed border-primary/30 rounded-lg p-4 bg-primary/5 space-y-3">
            <h4 className="text-xs font-bold text-primary tracking-wider uppercase">Comparativa de Arqueo (Administrador)</h4>
            
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs font-mono">
              <div className="space-y-1">
                <span className="font-bold text-foreground">EFECTIVO:</span>
                <p className="text-muted-foreground">Esperado: ${stats.expectedCash.toFixed(2)}</p>
                <p className="text-muted-foreground">Contado: ${stats.countedCashVal.toFixed(2)}</p>
                <p className={`font-bold ${stats.cashDiff >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                  Diferencia: {stats.cashDiff >= 0 ? '+' : ''}${stats.cashDiff.toFixed(2)}
                </p>
              </div>

              <div className="space-y-1">
                <span className="font-bold text-foreground">TARJETA:</span>
                <p className="text-muted-foreground">Esperado: ${stats.totalCard.toFixed(2)}</p>
                <p className="text-muted-foreground">Contado: ${stats.countedCardVal.toFixed(2)}</p>
                <p className={`font-bold ${stats.cardDiff >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                  Diferencia: {stats.cardDiff >= 0 ? '+' : ''}${stats.cardDiff.toFixed(2)}
                </p>
              </div>

              <div className="space-y-1">
                <span className="font-bold text-foreground">TRANSFERENCIA:</span>
                <p className="text-muted-foreground">Esperado: ${stats.totalTransfer.toFixed(2)}</p>
                <p className="text-muted-foreground">Contado: ${stats.countedTransferVal.toFixed(2)}</p>
                <p className={`font-bold ${stats.transferDiff >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                  Diferencia: {stats.transferDiff >= 0 ? '+' : ''}${stats.transferDiff.toFixed(2)}
                </p>
              </div>
            </div>
          </div>
        )}

        <div>
          <Label className="text-xs">Notas del corte</Label>
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Observaciones del corte..." className="mt-1" />
        </div>
        <Button onClick={handleSaveCut} className="w-full bg-primary" disabled={saveCutMutation.isPending}>
          <Receipt className="w-4 h-4 mr-2" /> Cerrar corte
        </Button>
      </Card>

      {/* Mantenimiento */}
      <Card className="p-4 border-dashed border-primary/40 bg-primary/5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <h4 className="text-sm font-semibold flex items-center gap-1.5"><FileSpreadsheet className="w-4 h-4 text-primary" /> Mantenimiento del ciclo</h4>
          <p className="text-xs text-muted-foreground">Ciclo actual: {todayCuts.length} / {MAX_CUTS_BEFORE_CLEANUP} cortes. Puedes descargar el respaldo y limpiar la base de datos en cualquier momento (solo se borran cortes ya cerrados).</p>
        </div>
        <Button onClick={handleExportExcelAndClean} disabled={isCleaning || !!pendingCleanup} size="sm" variant="outline" className="text-destructive hover:bg-destructive/10 border-destructive/30 hover:border-destructive">
          {isCleaning ? 'Generando archivo...' : 'Descargar Excel y Limpiar BD'}
        </Button>
      </Card>

      {cleanupDialog}
      {cleanupReportCard}
      {exportStatusCard}

      <PreviousCuts cuts={todayCuts} />

      {/* Expense dialog */}
      {showExpense && (
        <Dialog open onOpenChange={() => setShowExpense(false)}>
          <DialogContent className="sm:max-w-sm">
            <DialogHeader><DialogTitle className="font-display">Registrar gasto</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div><Label>Descripción</Label><Input value={expenseForm.description} onChange={(e) => setExpenseForm(p => ({ ...p, description: e.target.value }))} className="mt-1" /></div>
              <div><Label>Monto ($)</Label><Input type="number" min="0.01" step="0.01" value={expenseForm.amount} onChange={(e) => setExpenseForm(p => ({ ...p, amount: e.target.value }))} className="mt-1" /></div>
              <div>
                <Label>Categoría</Label>
                <Select value={expenseForm.category} onValueChange={(v) => setExpenseForm(p => ({ ...p, category: v }))}>
                  <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {EXPENSE_CATEGORIES.map(c => <SelectItem key={c.id} value={c.id}>{c.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setShowExpense(false)}>Cancelar</Button>
              <Button onClick={handleSaveExpense} className="bg-primary">Guardar</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

    </div>
  );
}