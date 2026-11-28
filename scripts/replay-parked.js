// Replay parked jobs (ones that exhausted retries): lists them and puts them
// back on the queue with a fresh attempt budget.
import { openDb } from '../src/db.js';
import { config } from '../src/config.js';

const db = openDb(config.dbPath);
const parked = db.prepare(`SELECT * FROM jobs WHERE status = 'parked'`).all();
if (parked.length === 0) {
  console.log('no parked jobs');
  process.exit(0);
}
for (const job of parked) {
  db.prepare(`UPDATE jobs SET status = 'pending', attempts = 0, next_attempt_at = ? WHERE id = ?`)
    .run(String(Date.now()), job.id);
  console.log(`requeued job ${job.id} (order ${job.order_id}, was parked: ${job.last_error})`);
}
