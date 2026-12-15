/**
 * Pruebas locales (sin red): cortesías, ceil al peso, corte, ajustar stock.
 * Run: node scripts/test-courtesy-cashcut.mjs
 */
import assert from 'node:assert/strict';
import { ceilPeso } from '../src/lib/money.js';
import {
  getOrderCourtesyValue,
  summarizeCourtesy,
  buildSalePaymentFields,
} from '../src/lib/courtesy.js';
import { validateAdjustMeasurements } from '../src/lib/inventoryCount.js';

const CLIENT_ID_REGEX = /\[METADATA:client_id=([A-Za-z0-9-]+)\]/;
function deserializeOrder(o) {
  if (!o) return o;
  let paymentMethod = o.payment_method;
  let notes = o.notes || '';
  let customerName = '';
  const clientMatchId = (notes || '').match(CLIENT_ID_REGEX);
  const clientId = clientMatchId ? clientMatchId[1] : '';
  if (clientId) notes = notes.replace(CLIENT_ID_REGEX, '').trim();
  if (notes.includes('[METADATA:payment_method=cortesia]')) {
    paymentMethod = 'cortesia';
    notes = notes.replace('[METADATA:payment_method=cortesia]', '').trim();
  }
  const clientMatch = notes.match(/^\[CLIENTE:([^\]]+)\]/);
  if (clientMatch) {
    customerName = clientMatch[1].trim();
    notes = notes.replace(/^\[CLIENTE:[^\]]+\]\s*/, '').trim();
  }
  return { ...o, payment_method: paymentMethod, customer_name: customerName, client_id: clientId, notes };
}

function serializeOrderNotes(userNotes, paymentMethod, customerName, clientId) {
  let notes = userNotes || '';
  if (customerName && customerName.trim()) {
    notes = `[CLIENTE:${customerName.trim()}] ${notes}`.trim();
  }
  if (paymentMethod === 'cortesia') {
    notes = `${notes}\n[METADATA:payment_method=cortesia]`.trim();
  }
  if (clientId) {
    notes = `${notes}\n[METADATA:client_id=${clientId}]`.trim();
  }
  return notes;
}

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

test('ceilPeso: 212.50 → 213', () => {
  assert.equal(ceilPeso(212.5), 213);
  assert.equal(ceilPeso(213), 213);
  assert.equal(ceilPeso(0.01), 1);
  assert.equal(ceilPeso(0), 0);
  assert.equal(ceilPeso(-5), 0);
});

test('buildSalePaymentFields: cortesía guarda valor ceil y total 0', () => {
  const fields = buildSalePaymentFields({
    paymentMethod: 'cortesia',
    subtotal: 149.2,
    commission: 0,
    realIncome: 149.2,
  });
  assert.equal(fields.total, 0);
  assert.equal(fields.real_income, 0);
  assert.equal(fields.payment_method, 'efectivo');
  assert.equal(fields.courtesy_value, 150);
});

test('buildSalePaymentFields: efectivo ceil total', () => {
  const fields = buildSalePaymentFields({
    paymentMethod: 'efectivo',
    subtotal: 80.1,
    commission: 0,
    realIncome: 80.1,
  });
  assert.equal(fields.total, 81);
  assert.equal(fields.courtesy_value, 0);
  assert.equal(fields.real_income, 81);
});

test('buildSalePaymentFields: tarjeta ceil comisión', () => {
  const subtotal = ceilPeso(100);
  const commission = ceilPeso(subtotal * 0.035);
  const fields = buildSalePaymentFields({
    paymentMethod: 'tarjeta',
    subtotal,
    commission,
    realIncome: subtotal - commission,
  });
  assert.equal(fields.total, 100);
  assert.equal(fields.card_commission, 4);
  assert.equal(fields.real_income, 96);
});

test('getOrderCourtesyValue: usa courtesy_value ceil', () => {
  assert.equal(getOrderCourtesyValue({ payment_method: 'cortesia', courtesy_value: 120.2, subtotal: 99 }), 121);
});

test('getOrderCourtesyValue: fallback a subtotal en órdenes viejas', () => {
  assert.equal(getOrderCourtesyValue({ payment_method: 'cortesia', subtotal: 95.1 }), 96);
});

test('summarizeCourtesy: cuenta y suma; no mezcla efectivo', () => {
  const orders = [
    { payment_method: 'efectivo', total: 100, subtotal: 100 },
    { payment_method: 'cortesia', total: 0, courtesy_value: 60, subtotal: 60 },
    { payment_method: 'cortesia', total: 0, subtotal: 40.2 },
    { payment_method: 'tarjeta', total: 200, subtotal: 200 },
  ];
  const { count, total } = summarizeCourtesy(orders);
  assert.equal(count, 2);
  assert.equal(total, 101);
});

test('corte fake: cortesías fuera de efectivo; canceladas fuera de ventas', () => {
  const rawOrders = [
    { id: '1', status: 'entregada', total: 100, subtotal: 100, payment_method: 'efectivo', notes: '' },
    {
      id: '2', status: 'entregada', total: 0, subtotal: 75, courtesy_value: 75,
      payment_method: 'efectivo',
      notes: serializeOrderNotes('', 'cortesia', 'Cliente VIP', 'cid-test-1'),
    },
    { id: '3', status: 'cancelada', total: 50, subtotal: 50, payment_method: 'efectivo', notes: '' },
  ];
  const orders = rawOrders.map(deserializeOrder);
  const active = orders.filter((o) => o.status !== 'cancelada');
  const cancelled = orders.filter((o) => o.status === 'cancelada');
  const courtesy = active.find((o) => o.payment_method === 'cortesia');
  assert.equal(courtesy.customer_name, 'Cliente VIP');
  const totalCash = ceilPeso(active.filter((o) => o.payment_method === 'efectivo').reduce((s, o) => s + (o.total || 0), 0));
  const expectedCash = ceilPeso(totalCash - 10);
  const { count, total: totalCourtesy } = summarizeCourtesy(active);
  const totalSales = ceilPeso(active.reduce((s, o) => s + (o.total || 0), 0));
  assert.equal(totalCash, 100);
  assert.equal(expectedCash, 90);
  assert.equal(count, 1);
  assert.equal(totalCourtesy, 75);
  assert.equal(totalSales, 100);
  assert.equal(cancelled.length, 1);
});

test('ajustar stock: bloquea sin mediciones', () => {
  const r = validateAdjustMeasurements([]);
  assert.equal(r.ok, false);
  assert.match(r.message, /recipiente|peso/i);
});

test('ajustar stock: bloquea sin recipiente', () => {
  const r = validateAdjustMeasurements([{ container_id: '', gross_weight: '500' }]);
  assert.equal(r.ok, false);
  assert.match(r.message, /recipiente/i);
});

test('ajustar stock: bloquea peso vacío (no stock 0)', () => {
  const r = validateAdjustMeasurements([{ container_id: 'c1', gross_weight: '' }]);
  assert.equal(r.ok, false);
  assert.match(r.message, /peso/i);
  assert.match(r.message, /0/);
});

test('ajustar stock: ok con recipiente y peso', () => {
  const r = validateAdjustMeasurements([{ container_id: 'c1', gross_weight: '500' }]);
  assert.equal(r.ok, true);
});

console.log(`\n${passed} tests passed`);
