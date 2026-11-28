// Send a correctly signed orders/create webhook (and a duplicate of it) to the
// running service. Usage: node scripts/send-webhook.js [orderId]
import crypto from 'node:crypto';

const secret = process.env.WEBHOOK_SECRET || 'dev-secret';
const base = process.env.APP_BASE_URL || 'http://localhost:3000';
const orderId = process.argv[2] || `ord_${Date.now()}`;

const payload = JSON.stringify({
  order_id: orderId,
  address: { name: 'Asha Rao', line1: '12 MG Road', city: 'Bengaluru', zip: '560001' },
  items: [{ sku: 'tee-black-m', qty: 2 }, { sku: 'cap-red', qty: 1 }],
});
const webhookId = `wh_${orderId}`;
const signature = crypto.createHmac('sha256', secret).update(payload).digest('base64');

async function send(label) {
  const res = await fetch(`${base}/webhooks/orders-create`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-shop-hmac-sha256': signature,
      'x-shop-webhook-id': webhookId,
    },
    body: payload,
  });
  console.log(`${label}: HTTP ${res.status}`, await res.json());
}

await send('first delivery');
await send('duplicate delivery');
console.log('watch the service logs: exactly one shipment should be created for', orderId);
