// Central config: everything overridable by env so tests can run fast and
// production values come from the environment, never from code.
const env = process.env;
export const config = {
  port: Number(env.PORT || 3000),
  courierPort: Number(env.COURIER_PORT || 3003),
  courierBaseUrl: env.COURIER_BASE_URL || `http://localhost:${env.COURIER_PORT || 3003}`,
  webhookSecret: env.WEBHOOK_SECRET || 'dev-secret',
  dbPath: env.DB_PATH || './data.sqlite',
  workerPollMs: Number(env.WORKER_POLL_MS || 250),
  courierTimeoutMs: Number(env.COURIER_TIMEOUT_MS || 3000),
  backoffBaseMs: Number(env.BACKOFF_BASE_MS || 500),
  maxAttempts: Number(env.MAX_ATTEMPTS || 5),
};

export function makeConfig(overrides = {}) {
  return { ...config, ...overrides };
}
