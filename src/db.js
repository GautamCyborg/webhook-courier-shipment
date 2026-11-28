import { DatabaseSync } from 'node:sqlite';

// One small SQLite database is the source of truth for orders, shipments and
// the job queue. Uniqueness constraints are what make idempotency safe even
// under concurrent duplicate deliveries.
export function openDb(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS orders (
      order_id        TEXT PRIMARY KEY,
      webhook_id      TEXT UNIQUE,
      payload         TEXT NOT NULL,
      shipment_id     TEXT,
      shipment_status TEXT NOT NULL DEFAULT 'pending',
      created_at      TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS jobs (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id        TEXT NOT NULL REFERENCES orders(order_id),
      kind            TEXT NOT NULL DEFAULT 'create_shipment',
      status          TEXT NOT NULL DEFAULT 'pending', -- pending | done | parked
      attempts        INTEGER NOT NULL DEFAULT 0,
      max_attempts    INTEGER NOT NULL DEFAULT 5,
      next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_error      TEXT,
      created_at      TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_jobs_due ON jobs(status, next_attempt_at);
  `);
  return db;
}

// Returns 'created' for a brand new order, 'duplicate' when the same webhook
// or order was already stored. The INSERT OR IGNORE + change count keeps this
// race-safe without a transaction spanning the network.
export function recordOrder(db, { orderId, webhookId, payload }) {
  const existing = db
    .prepare('SELECT order_id FROM orders WHERE order_id = ? OR webhook_id = ?')
    .get(orderId, webhookId ?? null);
  if (existing) return 'duplicate';
  const res = db
    .prepare('INSERT OR IGNORE INTO orders (order_id, webhook_id, payload) VALUES (?, ?, ?)')
    .run(orderId, webhookId ?? null, payload);
  return res.changes > 0 ? 'created' : 'duplicate';
}

export function enqueueJob(db, orderId, { maxAttempts = 5, delayMs = 0 } = {}) {
  // next_attempt_at is epoch milliseconds as TEXT (compared via CAST), which
  // keeps sub-second delays and retry scheduling exact.
  db.prepare(
    `INSERT INTO jobs (order_id, max_attempts, next_attempt_at) VALUES (?, ?, ?)`
  ).run(orderId, maxAttempts, String(Date.now() + delayMs));
}

export function dueJobs(db, limit = 5) {
  return db
    .prepare(`SELECT * FROM jobs WHERE status = 'pending' AND CAST(next_attempt_at AS INTEGER) <= ? ORDER BY id LIMIT ?`)
    .all(String(Date.now()), limit);
}

export function markJobDone(db, jobId) {
  db.prepare(`UPDATE jobs SET status = 'done' WHERE id = ?`).run(jobId);
}

export function markJobRetry(db, jobId, delayMs, err) {
  db.prepare(
    `UPDATE jobs SET attempts = attempts + 1, next_attempt_at = ?, last_error = ? WHERE id = ?`
  ).run(String(Date.now() + delayMs), String(err).slice(0, 500), jobId);
}

export function parkJob(db, jobId, err) {
  db.prepare(
    `UPDATE jobs SET status = 'parked', attempts = attempts + 1, last_error = ? WHERE id = ?`
  ).run(String(err).slice(0, 500), jobId);
}

export function confirmShipment(db, orderId, shipmentId) {
  db.prepare(
    `UPDATE orders SET shipment_id = ?, shipment_status = 'confirmed' WHERE order_id = ?`
  ).run(shipmentId, orderId);
}
