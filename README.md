# orders/create → courier shipment integration

Small Node.js service that receives a store's `orders/create` webhook and
creates a shipment with an unreliable courier — safely, asynchronously, and
without duplicates.

Zero dependencies: plain `node:http` + `node:sqlite`. Requires Node ≥ 22.5.

## Run it

```bash
cp .env.example .env   # optional; sane defaults are built in
npm start              # starts the mock courier AND the webhook service
```

Then send a signed test webhook (plus a duplicate of it):

```bash
npm run send-webhook
```

Watch the logs: exactly one shipment is created, even though the webhook was
delivered twice. Other commands:

```bash
npm test                # 9 tests around the parts most likely to break
npm run reconcile       # find orders with no confirmed shipment, adopt or retry
npm run replay-parked   # put jobs that exhausted retries back on the queue
```

## How it works

1. `POST /webhooks/orders-create` verifies `X-Shop-Hmac-Sha256`
   (base64 HMAC-SHA256 over the **raw** body, timing-safe compare) and rejects
   bad signatures with 401. Valid webhooks are stored and acknowledged in
   well under a second — all courier work happens in the background.
2. **Idempotency** lives in the database: `orders.order_id` is the primary key
   and `orders.webhook_id` (the `X-Shop-Webhook-Id` header) is unique. A
   duplicate delivery is acknowledged with `{"status":"duplicate"}` and never
   enqueues work again.
3. A **DB-backed queue** (`jobs` table) with an in-process worker creates the
   shipment. The worker first asks the courier
   `GET /shipments?reference=<orderId>` — this is what saves us when the
   courier *created* a shipment and then timed out: instead of blindly
   re-POSTing (the courier is not idempotent), the worker adopts the existing
   shipment.
4. **Retries**: 429 waits for `Retry-After`; other failures use exponential
   backoff with jitter. After 5 attempts the job is **parked** — visible at
   `GET /jobs/parked`, replayable at `POST /jobs/:id/replay` or
   `npm run replay-parked`.
5. **Reconciliation** (`npm run reconcile`) finds orders with no confirmed
   shipment, asks the courier whether one exists anyway (timeout case), adopts
   it if so, otherwise re-enqueues the job.

## Design decisions

- **SQLite for everything** (orders + queue). One file, zero infrastructure,
  and uniqueness constraints do the idempotency work transactionally. For a
  2–3 hour slice this beats standing up Redis; the trade-off is below.
- **Pre-create lookup instead of "at-least-once + dedupe later."** The
  timeout-after-create case is the classic duplicate-shipment bug. Asking
  `GET /shipments?reference=` *before* every create turns "did my last attempt
  land?" into a cheap read, and it is the same operation reconciliation uses.
- **Fast acknowledge, real work async.** The webhook handler never touches the
  courier, so slow couriers can't time out the store's webhook pipeline and
  cause even more duplicate deliveries.
- **Parking beats infinite retries.** A courier that is down for hours should
  not be hammered; parked jobs are inspectable and one command replays them
  once the courier is healthy.

### Queue trade-off: DB-backed vs BullMQ/Redis

I chose a DB-backed queue with a single worker. It survives restarts (jobs are
rows, not memory) and adds nothing to deploy. BullMQ/Redis would give multiple
concurrent workers, delayed-job primitives and a nicer ops UI, at the cost of
running Redis. With one worker the DB version is strictly simpler; the moment
you need several workers you need a claim/lease mechanism here, and that's the
point where I'd switch to BullMQ.

## With another day I would

- Extract a proper claim step (`UPDATE jobs SET status='running' ... RETURNING`)
  so multiple workers can run safely, or move to BullMQ.
- Add Prometheus-style metrics (queue depth, parked count, courier latency).
- Alert on parked jobs instead of waiting for someone to look.
- Signature-timestamp tolerance (reject webhooks older than N minutes).

## Deliberately left out

- UI, deployment config, framework (plain `node:http` is enough here).
- Auth on the ops endpoints (`/jobs/*`, `/orders`) — fine locally, needs a
  token in production.
- Shipment status webhooks *from* the courier (spec doesn't model them;
  `shipment_status` moves to `confirmed` when the courier acknowledges).

## Tests

`npm test` covers the parts most likely to break: HMAC verification (valid /
wrong secret / tampered body / missing header), duplicate webhook deliveries
(same and new delivery id), the timeout-after-create adoption path, 429
`Retry-After` handling, park-and-replay, and reconciliation.
