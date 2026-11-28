import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { makeConfig } from '../src/config.js';
import { startStubCourier, signedWebhook, startApp } from './helpers.js';

let app, baseUrl, courier;
const secret = 'test-secret';

before(async () => {
  courier = await startStubCourier();
  app = createApp(makeConfig({
    dbPath: ':memory:',
    courierBaseUrl: courier.baseUrl,
    webhookSecret: secret,
    workerPollMs: 60 * 60 * 1000, // never auto-tick; tests drive worker.tick()
  }), { logger: { log() {}, warn() {}, error() {} } });
  baseUrl = await startApp(app);
});

after(() => { app.worker.stop(); app.server.close(); app.server.closeAllConnections?.(); courier.server.close(); courier.server.closeAllConnections?.(); });

test('invalid signature -> 401 and nothing stored', async () => {
  const res = await fetch(`${baseUrl}/webhooks/orders-create`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-shop-hmac-sha256': 'bogus' },
    body: JSON.stringify({ order_id: 'ord_bad' }),
  });
  assert.equal(res.status, 401);
  assert.equal(app.db.prepare('SELECT COUNT(*) c FROM orders').get().c, 0);
});

test('valid webhook accepted, duplicate delivery does not enqueue twice', async () => {
  const wh = signedWebhook({ orderId: 'ord_100', secret });
  const first = await fetch(`${baseUrl}/webhooks/orders-create`, { method: 'POST', headers: wh.headers, body: wh.payload });
  assert.equal((await first.json()).status, 'accepted');

  const dup = await fetch(`${baseUrl}/webhooks/orders-create`, { method: 'POST', headers: wh.headers, body: wh.payload });
  assert.equal((await dup.json()).status, 'duplicate');

  // same order, different webhook id (store-side retry with a new delivery id)
  const wh2 = signedWebhook({ orderId: 'ord_100', secret, webhookId: 'wh_other' });
  const dup2 = await fetch(`${baseUrl}/webhooks/orders-create`, { method: 'POST', headers: wh2.headers, body: wh2.payload });
  assert.equal((await dup2.json()).status, 'duplicate');

  assert.equal(app.db.prepare('SELECT COUNT(*) c FROM orders').get().c, 1);
  assert.equal(app.db.prepare(`SELECT COUNT(*) c FROM jobs WHERE status != 'done'`).get().c, 1);
});

test('worker creates exactly one shipment for duplicated webhooks', async () => {
  courier.state.behavior = { kind: 'ok' };
  await app.worker.tick();
  await app.worker.tick(); // second pass must be a no-op
  assert.equal(courier.state.shipments.filter((s) => s.reference === 'ord_100').length, 1);
  const order = app.db.prepare(`SELECT * FROM orders WHERE order_id = 'ord_100'`).get();
  assert.equal(order.shipment_status, 'confirmed');
  assert.equal(order.shipment_id, 'shp_1');
});
