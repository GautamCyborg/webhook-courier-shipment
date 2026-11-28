import http from 'node:http';
import { openDb, recordOrder, enqueueJob, confirmShipment } from './db.js';
import { verify } from './hmac.js';
import { makeCourierClient } from './courier.js';
import { startWorker } from './queue.js';

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(body);
}

function extractOrderId(payload) {
  return String(payload.order_id ?? payload.id ?? payload.order?.id ?? '');
}

// createApp wires everything and returns the pieces so tests can drive them
// directly (deterministic worker ticks, in-memory DB, ephemeral ports).
export function createApp(config, { logger = console } = {}) {
  const db = openDb(config.dbPath);
  const courier = makeCourierClient({ baseUrl: config.courierBaseUrl, timeoutMs: config.courierTimeoutMs });
  const worker = startWorker({ db, courier, pollMs: config.workerPollMs, backoffBaseMs: config.backoffBaseMs, logger });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {

    if (req.method === 'POST' && url.pathname === '/webhooks/orders-create') {
      const raw = await readRawBody(req);
      if (!verify(raw, config.webhookSecret, req.headers['x-shop-hmac-sha256'])) {
        return send(res, 401, { error: 'invalid signature' });
      }
      let payload;
      try {
        payload = JSON.parse(raw.toString('utf8'));
      } catch {
        return send(res, 400, { error: 'invalid JSON' });
      }
      const orderId = extractOrderId(payload);
      if (!orderId) return send(res, 400, { error: 'missing order id' });

      const webhookId = req.headers['x-shop-webhook-id'] ?? null;
      const outcome = recordOrder(db, { orderId, webhookId, payload: raw.toString('utf8') });
      if (outcome === 'duplicate') {
        // Same delivery again: acknowledge without enqueueing more work.
        return send(res, 200, { status: 'duplicate' });
      }
      enqueueJob(db, orderId, { maxAttempts: config.maxAttempts });
      return send(res, 200, { status: 'accepted' });
    }

    // Small operational surface so parked work is visible and replayable.
    if (req.method === 'GET' && url.pathname === '/jobs/parked') {
      const parked = db.prepare(`SELECT * FROM jobs WHERE status = 'parked' ORDER BY id`).all();
      return send(res, 200, { parked });
    }

    const replayMatch = url.pathname.match(/^\/jobs\/(\d+)\/replay$/);
    if (req.method === 'POST' && replayMatch) {
      const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(Number(replayMatch[1]));
      if (!job) return send(res, 404, { error: 'no such job' });
      if (job.status !== 'parked') return send(res, 409, { error: `job is ${job.status}, not parked` });
      db.prepare(`UPDATE jobs SET status = 'pending', attempts = 0, next_attempt_at = ? WHERE id = ?`)
        .run(String(Date.now()), job.id);
      return send(res, 200, { status: 'requeued', jobId: job.id });
    }

    if (req.method === 'GET' && url.pathname === '/orders') {
      return send(res, 200, { orders: db.prepare('SELECT * FROM orders ORDER BY created_at').all() });
    }

    send(res, 404, { error: 'not found' });
    } catch (err) {
      // Never leave a webhook caller hanging; a 500 tells the store to retry.
      logger.error('[http] handler failed:', err);
      if (!res.headersSent) send(res, 500, { error: 'internal error' });
    }
  });

  return { server, db, courier, worker, config };
}
