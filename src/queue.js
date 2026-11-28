import { dueJobs, markJobDone, markJobRetry, parkJob, confirmShipment } from './db.js';

// DB-backed queue with a single in-process worker.
// Trade-off (expanded in README): vs BullMQ/Redis this has zero extra
// infrastructure and survives restarts because jobs live in SQLite; it cannot
// scale to multiple workers without a proper claim/lease mechanism.
export function startWorker({ db, courier, pollMs, backoffBaseMs, logger = console }) {
  let stopped = false;
  let running = false;

  async function processJob(job) {
    const order = db.prepare('SELECT * FROM orders WHERE order_id = ?').get(job.order_id);
    if (!order) return markJobDone(db, job.id); // nothing to do, don't park junk
    if (order.shipment_status === 'confirmed') return markJobDone(db, job.id);

    const payload = JSON.parse(order.payload);
    const items = payload.items ?? payload.line_items ?? [];
    const address = payload.address ?? payload.shipping_address ?? {};

    try {
      const result = await courier.createShipment({ reference: order.order_id, address, items });
      confirmShipment(db, order.order_id, result.shipmentId);
      markJobDone(db, job.id);
      if (result.alreadyExisted) {
        logger.log(`[worker] order ${order.order_id}: adopted existing shipment ${result.shipmentId}`);
      } else {
        logger.log(`[worker] order ${order.order_id}: created shipment ${result.shipmentId}`);
      }
    } catch (err) {
      const attempts = job.attempts + 1;
      if (attempts >= job.max_attempts) {
        parkJob(db, job.id, err);
        logger.warn(`[worker] order ${order.order_id}: parked after ${attempts} attempts (${err.message})`);
        return;
      }
      // Honour Retry-After on 429; otherwise exponential backoff with jitter.
      const delay = err.status === 429 && err.retryAfterMs != null
        ? err.retryAfterMs
        : backoffBaseMs * 2 ** (attempts - 1) + Math.floor(Math.random() * backoffBaseMs);
      markJobRetry(db, job.id, delay, err);
      logger.warn(`[worker] order ${order.order_id}: attempt ${attempts} failed (${err.message}), retry in ${delay}ms`);
    }
  }

  async function tick() {
    if (stopped || running) return;
    running = true;
    try {
      for (const job of dueJobs(db)) await processJob(job);
    } catch (err) {
      logger.error('[worker] tick failed:', err);
    } finally {
      running = false;
    }
  }

  const timer = setInterval(tick, pollMs);
  timer.unref?.();
  return {
    tick, // exposed for tests: run one deterministic pass
    stop() { stopped = true; clearInterval(timer); },
  };
}
