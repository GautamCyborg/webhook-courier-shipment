import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { makeConfig } from '../src/config.js';
import { startStubCourier, signedWebhook, startApp, sleep } from './helpers.js';

let app, baseUrl, courier;
const secret = 'test-secret';

before(async () => {
  courier = await startStubCourier();
  app = createApp(makeConfig({
    dbPath: ':memory:',
    courierBaseUrl: courier.baseUrl,
    webhookSecret: secret,
    workerPollMs: 60 * 60 * 1000,
    courierTimeoutMs: 100,   // shorter than the stub's timeout hang
    backoffBaseMs: 10,
    maxAttempts: 3,
  }), { logger: { log() {}, warn() {}, error() {} } });
  baseUrl = await startApp(app);
});

after(() => { app.worker.stop(); app.server.close(); app.server.closeAllConnections?.(); courier.server.close(); courier.server.closeAllConnections?.(); });

async function postOrder(orderId) {
  const wh = signedWebhook({ orderId, secret });
  const res = await fetch(`${baseUrl}/webhooks/orders-create`, { method: 'POST', headers: wh.headers, body: wh.payload });
  assert.equal(res.status, 200);
}

test('courier creates then times out: retry adopts, never duplicates', async () => {
  courier.state.behavior = { kind: 'timeout', hangMs: 300 };
  await postOrder('ord_timeout');
  await app.worker.tick();            // POST aborts at 100ms, but server already stored it
  await sleep(350);                   // let the stub finish + backoff pass
  await app.worker.tick();            // pre-check finds the created shipment
  const shipments = courier.state.shipments.filter((s) => s.reference === 'ord_timeout');
  assert.equal(shipments.length, 1, 'must not create a second shipment');
  assert.equal(courier.state.postCount, 1, 'second pass should not POST again');
  const order = app.db.prepare(`SELECT * FROM orders WHERE order_id = 'ord_timeout'`).get();
  assert.equal(order.shipment_status, 'confirmed');
});

test('429 is retried only after Retry-After', async () => {
  courier.state.behavior = { kind: 'ratelimit', retryAfter: 1 };
  await postOrder('ord_rl');
  const t0 = Date.now();
  const postsBefore = courier.state.postCount;
  await app.worker.tick();            // hits 429
  const job = app.db.prepare(`SELECT j.* FROM jobs j JOIN orders o ON o.order_id = j.order_id WHERE o.order_id = 'ord_rl'`).get();
  assert.ok(Number(job.next_attempt_at) - t0 >= 900, 'retry scheduled after Retry-After');
  await app.worker.tick();            // too early: still pending, no new POST
  assert.equal(courier.state.postCount, postsBefore + 1);
  courier.state.behavior = { kind: 'ok' };
  await sleep(1100);
  await app.worker.tick();
  assert.equal(app.db.prepare(`SELECT shipment_status s FROM orders WHERE order_id = 'ord_rl'`).get().s, 'confirmed');
});

test('persistent 5xx parks the job; replay recovers it', async () => {
  courier.state.behavior = { kind: 'fail' };
  await postOrder('ord_park');
  for (let i = 0; i < 3; i++) { await app.worker.tick(); await sleep(50); }
  const parked = app.db.prepare(`SELECT j.status FROM jobs j JOIN orders o ON o.order_id = j.order_id WHERE o.order_id = 'ord_park'`).get();
  assert.equal(parked.status, 'parked');

  // visible via the ops endpoint, replayable when the courier is healthy again
  const list = await (await fetch(`${baseUrl}/jobs/parked`)).json();
  const jobId = list.parked.find((j) => j.order_id === 'ord_park').id;
  courier.state.behavior = { kind: 'ok' };
  const replay = await fetch(`${baseUrl}/jobs/${jobId}/replay`, { method: 'POST' });
  assert.equal(replay.status, 200);
  await app.worker.tick();
  assert.equal(app.db.prepare(`SELECT shipment_status s FROM orders WHERE order_id = 'ord_park'`).get().s, 'confirmed');
});

test('reconcile script adopts a shipment created during a timeout', async () => {
  // order stored, courier already has it (timed-out create), worker never ran
  await postOrder('ord_recon');
  courier.state.shipments.push({ shipmentId: 'shp_recon', reference: 'ord_recon' });
  const { execFile } = await import('node:child_process');
  const dbFile = '/tmp/reconcile-test.sqlite';
    // point the script at a fresh file DB seeded with the stuck order
  const { openDb, recordOrder, enqueueJob } = await import('../src/db.js');
  const fs = await import('node:fs');
  fs.rmSync(dbFile, { force: true });
  const db = openDb(dbFile);
  recordOrder(db, { orderId: 'ord_recon2', webhookId: 'wh_recon2', payload: '{"order_id":"ord_recon2"}' });
  db.close();
  courier.state.shipments.push({ shipmentId: 'shp_recon2', reference: 'ord_recon2' });
  await new Promise((resolve, reject) => {
    execFile(process.execPath, ['scripts/reconcile.js'], {
      cwd: new URL('..', import.meta.url).pathname,
      env: { ...process.env, DB_PATH: dbFile, COURIER_BASE_URL: courier.baseUrl },
    }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
  const db2 = openDb(dbFile);
  const row = db2.prepare(`SELECT * FROM orders WHERE order_id = 'ord_recon2'`).get();
  assert.equal(row.shipment_status, 'confirmed');
  assert.equal(row.shipment_id, 'shp_recon2');
  assert.equal(courier.state.shipments.filter((s) => s.reference === 'ord_recon2').length, 1);
  db2.close();
});
