import { pool } from '../db/pool';
import { env } from '../config/env';
import { outboxCfg } from '../config/outbox';
import { withTransaction } from './rooms';
import { getProducer, ensureTopics } from './kafka';

// Takes due PENDING rows, publishes them to Kafka, and marks them PUBLISHED.
// All of it happens in one transaction: if publishing fails, the rows stay PENDING.
export async function relayOnce(): Promise<number> {
  return withTransaction(async (client) => {
    const due = await client.query(
      "SELECT id, room_id, transcript_r2_key, attempts FROM ai_outbox " +
        "WHERE status = 'PENDING' AND next_run_at <= NOW() " +
        'ORDER BY next_run_at, created_at LIMIT $1 FOR UPDATE SKIP LOCKED',
      [outboxCfg.batchSize]
    );
    if (due.rowCount === 0) return 0;

    const producer = await getProducer();
    await producer.send({
      topic: env.kafka.topicFinalized,
      messages: due.rows.map((r) => ({
        key: r.room_id as string,
        value: JSON.stringify({
          eventId: r.id,
          roomId: r.room_id,
          transcriptR2Key: r.transcript_r2_key,
          attempt: r.attempts + 1,
        }),
      })),
    });

    await client.query(
      "UPDATE ai_outbox SET status = 'PUBLISHED', published_at = NOW() WHERE id = ANY($1::uuid[])",
      [due.rows.map((r) => r.id)]
    );
    return due.rowCount ?? 0;
  });
}

export function startOutboxRelay(): void {
  let running = false;
  let lastLog = 0;

  ensureTopics().catch((err) => {
    console.error('Outbox relay: could not check Kafka topics yet:', err instanceof Error ? err.message : err);
  });

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      let n = 0;
      do {
        n = await relayOnce();
      } while (n >= outboxCfg.batchSize);
    } catch (err) {
      const now = Date.now();
      if (now - lastLog > outboxCfg.logThrottleMs) {
        lastLog = now;
        console.error('Outbox relay: could not publish (will retry):', err instanceof Error ? err.message : err);
      }
    } finally {
      running = false;
    }
  };

  void tick();
  const timer = setInterval(tick, outboxCfg.pollMs);
  timer.unref();
}
