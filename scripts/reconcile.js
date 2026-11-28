// Reconciliation stub: find orders with no confirmed shipment and make them
// right. Safe against the "courier created it but timed out" case because it
// asks the courier first and adopts the existing shipment instead of
// creating a new one. Run on a cron in production; here: npm run reconcile.
import { openDb, enqueueJob, confirmShipment } from '../src/db.js';
import { makeCourierClient } from '../src/courier.js';
import { config } from '../src/config.js';

const db = openDb(config.dbPath);
const courier = makeCourierClient({ baseUrl: config.courierBaseUrl, timeoutMs: config.courierTimeoutMs });

const stuck = db.prepare(`SELECT * FROM orders WHERE shipment_status != 'confirmed'`).all();
console.log(`reconcile: ${stuck.length} order(s) without a confirmed shipment`);

for (const order of stuck) {
  const existing = await courier.findByReference(order.order_id).catch(() => []);
  if (existing.length > 0) {
    confirmShipment(db, order.order_id, existing[0].shipmentId);
    console.log(`  ${order.order_id}: adopted existing shipment ${existing[0].shipmentId}`);
  } else {
    enqueueJob(db, order.order_id);
    console.log(`  ${order.order_id}: no shipment at courier, re-enqueued`);
  }
}
