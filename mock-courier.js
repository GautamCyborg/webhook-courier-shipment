// Mock courier API, per the assignment spec:
//   POST /shipments { reference, address, items } -> 201 { shipmentId, reference }
//     ~20% return 500, ~10% return 429 with Retry-After: 2,
//     ~10% create the shipment then hang (simulated timeout).
//     The courier is NOT idempotent: same reference twice = two shipments.
//   GET /shipments?reference=<orderId> -> { shipments: [...] }
//
// Improvement over the spec (used by the tests): X-Mock-Mode header can force
// a behaviour for a request: ok | fail | ratelimit | timeout.
import http from 'node:http';

const PORT = Number(process.env.COURIER_PORT || 3003);
const HANG_MS = Number(process.env.COURIER_HANG_MS || 10000);
const shipments = [];
let nextId = 1;

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

function pickBehaviour(forced) {
  if (forced) return forced;
  const r = Math.random();
  if (r < 0.2) return 'fail';
  if (r < 0.3) return 'ratelimit';
  if (r < 0.4) return 'timeout';
  return 'ok';
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (req.method === 'GET' && url.pathname === '/shipments') {
    const reference = url.searchParams.get('reference');
    const list = reference ? shipments.filter((s) => s.reference === reference) : shipments;
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ shipments: list }));
  }

  if (req.method === 'POST' && url.pathname === '/shipments') {
    const body = JSON.parse(await readBody(req) || '{}');
    const behaviour = pickBehaviour(req.headers['x-mock-mode']);

    if (behaviour === 'fail') {
      res.writeHead(500, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'courier exploded' }));
    }
    if (behaviour === 'ratelimit') {
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '2' });
      return res.end(JSON.stringify({ error: 'slow down' }));
    }

    // 'ok' and 'timeout' both create the shipment first. 'timeout' then hangs,
    // which is exactly the case that makes naive retries create duplicates.
    const shipment = { shipmentId: `shp_${nextId++}`, reference: body.reference, address: body.address, items: body.items };
    shipments.push(shipment);

    const respond = () => {
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ shipmentId: shipment.shipmentId, reference: shipment.reference }));
    };
    if (behaviour === 'timeout') setTimeout(respond, HANG_MS);
    else respond();
    return;
  }

  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found' }));
});

server.listen(PORT, () => console.log(`mock courier on :${PORT} (hang ${HANG_MS}ms)`));
