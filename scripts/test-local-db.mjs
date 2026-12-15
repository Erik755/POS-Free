import assert from 'node:assert/strict';
import { createEntities, resetLocalDatabase } from '../src/api/entities.js';

resetLocalDatabase();
const entities = createEntities();

const products = await entities.Product.list('sort_order');
assert.ok(products.length >= 5);
assert.ok(products.every((product) => product.is_active));

const created = await entities.Order.create({
  order_number: 99,
  status: 'pendiente',
  items: [{ product_id: products[0].id, product_name: products[0].name, price: products[0].price, quantity: 1, extras: [], note: '' }],
  subtotal: products[0].price,
  total: products[0].price,
  payment_method: 'efectivo',
  card_commission: 0,
  real_income: products[0].price,
  notes: 'Cliente: Prueba',
  sale_date: new Date().toISOString().slice(0, 10),
  cut_id: null,
  courtesy_value: 0,
});
assert.ok(created.id);

const updated = await entities.Order.update(created.id, { status: 'preparando' });
assert.equal(updated.status, 'preparando');

const pending = await entities.Order.filter({ cut_id: null }, '-created_date');
assert.ok(pending.some((order) => order.id === created.id));

await entities.Order.delete(created.id);
await assert.rejects(() => entities.Order.get(created.id), /no encontrado/);

console.log('ok - local database seed, create, update, filter and delete');
