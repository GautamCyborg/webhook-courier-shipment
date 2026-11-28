import http from 'node:http';
import crypto from 'node:crypto';

// A fully scriptable stub courier: each test decides exactly what the next
// POST does, so retries and edge cases are deterministic.
export function startStubCourier() {
  const state = { postCount: 0, shipments: [], behavior: { kind: 'ok' }, hangMs: 150 };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/shipments') {
      const reference = url.searchParams.get('reference');
      const list = reference ? state.shipments.filter((s) => s.reference === reference) : state.shipments;
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ shipments: list }));
    }
    if (req.method === 'POST' && url.pathname === '/shipments') {
      state.postCount++;
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const body = JSON.parse(raw);
        const b = state.behavior;
        if (b.kind === 'fail') {
          res.writeHead(500, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ error: 'boom' }));
        }
        if (b.kind === 'ratelimit') {
          res.writeHead(429, { 'content-type': 'application/json', 'retry-after': String(b.retryAfter ?? 2) });
          return res.end(JSON.stringify({ error: 'slow down' }));
        }
        // ok + timeout both persist first (courier is not idempotent)
        state.shipments.push({ shipmentId: `shp_${state.shipments.length + 1}`, reference: body.reference });
        const respond = () => {
          res.writeHead(201, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ shipmentId: state.shipments.at(-1).shipmentId, reference: body.reference }));
        };
        if (b.kind === 'timeout') setTimeout(respond, b.hangMs ?? state.hangMs);
        else respond();
      });
      return;
    }
    res.writeHead(404).end();
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, state, baseUrl: `http://127.0.0.1:${server.address().port}` }));
  });
}

export function signedWebhook({ orderId, secret, webhookId }) {
  const payload = JSON.stringify({
    order_id: orderId,
    address: { name: 'Test Person', city: 'Testville' },
    items: [{ sku: 'sku-1', qty: 1 }],
  });
  return {
    payload,
    headers: {
      'content-type': 'application/json',
      'x-shop-hmac-sha256': crypto.createHmac('sha256', secret).update(payload).digest('base64'),
      'x-shop-webhook-id': webhookId ?? `wh_${orderId}`,
    },
  };
}

export function startApp(app, ) {
  return new Promise((resolve) => {
    app.server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${app.server.address().port}`));
  });
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
