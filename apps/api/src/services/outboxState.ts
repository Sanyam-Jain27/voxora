import { pool } from '../db/pool';
import { env } from '../config/env';
import { workerCfg } from '../config/worker';
import { withTransaction } from './rooms';
import { getProducer } from './kafka';

export interface Claimed {
  outboxId: string;
  roomId: string;
  transcriptKey: string;
  attempts: number;
  maxAttempts: number;
}

const short = (msg: string, n = 300) => (msg.length > n ? msg.slice(0, n) : msg);

export async function alreadyDone(roomId: string): Promise<boolean> {
  const r = await pool.query(
    'SELECT EXISTS (SELECT 1 FROM room_ai_reports WHERE room_id = $1) ' +
      "OR COALESCE((SELECT ai_status = 'COMPLETED' FROM rooms WHERE id = $1), FALSE) AS done",
    [roomId]
  );
  return r.rows[0].done === true;
}

export async function markOutboxCompleted(roomId: string): Promise<void> {
  await pool.query("UPDATE ai_outbox SET status = 'COMPLETED' WHERE room_id = $1 AND status <> 'COMPLETED'", [roomId]);
}

// One statement decides who gets the job. Only one caller can ever win.
export async function claim(roomId: string, workerId: string): Promise<Claimed | null> {
  const r = await pool.query(
    "UPDATE ai_outbox SET status = 'PROCESSING', attempts = attempts + 1, locked_at = NOW(), locked_by = $2 " +
      "WHERE room_id = $1 AND status IN ('PENDING', 'PUBLISHED') AND next_run_at <= NOW() " +
      'RETURNING id, room_id, transcript_r2_key, attempts, max_attempts',
    [roomId, workerId]
  );
  if (r.rowCount === 0) return null;
  const row = r.rows[0];
  return {
    outboxId: row.id,
    roomId: row.room_id,
    transcriptKey: row.transcript_r2_key,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
  };
}

export async function markCompleted(c: Claimed): Promise<void> {
  await withTransaction(async (client) => {
    await client.query("UPDATE ai_outbox SET status = 'COMPLETED' WHERE id = $1", [c.outboxId]);
    await client.query("UPDATE rooms SET ai_status = 'COMPLETED', ai_error_message = NULL WHERE id = $1", [c.roomId]);
  });
}

// Puts the job back in line for later. The relay publishes it again once next_run_at has passed.
export async function scheduleRetry(c: Claimed, error: string): Promise<number> {
  const steps = workerCfg.backoffSeconds.length > 0 ? workerCfg.backoffSeconds : [30];
  const delay = steps[Math.min(c.attempts - 1, steps.length - 1)];
  await pool.query(
    "UPDATE ai_outbox SET status = 'PENDING', next_run_at = NOW() + ($2 * INTERVAL '1 second'), " +
      "last_error = $3, locked_at = NULL, locked_by = NULL WHERE id = $1 AND status = 'PROCESSING'",
    [c.outboxId, delay, short(error)]
  );
  return delay;
}

export async function markDead(c: Claimed, error: string): Promise<void> {
  const msg = short(error);
  await withTransaction(async (client) => {
    await client.query("UPDATE ai_outbox SET status = 'DEAD', last_error = $2 WHERE id = $1", [c.outboxId, msg]);
    await client.query("UPDATE rooms SET ai_status = 'FAILED', ai_error_message = $2 WHERE id = $1", [c.roomId, msg]);
  });
  await publishDlq(c.roomId, {
    reason: 'failed',
    eventId: c.outboxId,
    roomId: c.roomId,
    transcriptR2Key: c.transcriptKey,
    attempts: c.attempts,
    error: msg,
  });
}

// The database already says DEAD, so the DLQ is a best-effort notice. It never throws.
export async function publishDlq(key: string, payload: Record<string, unknown>): Promise<void> {
  for (let i = 1; i <= workerCfg.dlqPublishRetries; i++) {
    try {
      const producer = await getProducer();
      await producer.send({
        topic: env.kafka.topicDlq,
        messages: [{ key, value: JSON.stringify({ ...payload, failedAt: new Date().toISOString() }) }],
      });
      return;
    } catch (err) {
      console.error('DLQ publish failed (try ' + i + '):', err instanceof Error ? err.message : err);
      await new Promise((resolve) => setTimeout(resolve, 500 * i));
    }
  }
}

// Finds jobs a worker started but never finished (it probably crashed).
export async function reapStuck(): Promise<{ requeued: number; dead: number }> {
  const sec = workerCfg.stuckAfterSec;

  const back = await pool.query(
    "UPDATE ai_outbox SET status = 'PENDING', next_run_at = NOW(), locked_at = NULL, locked_by = NULL, " +
      "last_error = 'worker did not finish in time' " +
      "WHERE status = 'PROCESSING' AND locked_at < NOW() - ($1 * INTERVAL '1 second') AND attempts < max_attempts " +
      'RETURNING room_id',
    [sec]
  );

  const dead = await pool.query(
    "UPDATE ai_outbox SET status = 'DEAD', last_error = 'worker did not finish in time and no attempts are left' " +
      "WHERE status = 'PROCESSING' AND locked_at < NOW() - ($1 * INTERVAL '1 second') AND attempts >= max_attempts " +
      'RETURNING id, room_id, transcript_r2_key, attempts',
    [sec]
  );
  for (const row of dead.rows) {
    await pool.query("UPDATE rooms SET ai_status = 'FAILED', ai_error_message = $2 WHERE id = $1", [
      row.room_id,
      'AI processing did not finish in time',
    ]);
    await publishDlq(row.room_id, {
      reason: 'stuck',
      eventId: row.id,
      roomId: row.room_id,
      transcriptR2Key: row.transcript_r2_key,
      attempts: row.attempts,
      error: 'AI processing did not finish in time',
    });
  }
  return { requeued: back.rowCount ?? 0, dead: dead.rowCount ?? 0 };
}
