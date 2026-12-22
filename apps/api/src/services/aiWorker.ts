import { z } from 'zod';
import { pool } from '../db/pool';
import { env } from '../config/env';
import { workerCfg } from '../config/worker';
import { createConsumer, ensureTopics, disconnectProducer } from './kafka';
import { processRoom, PermanentError } from './aiProcessor';
import {
  alreadyDone,
  claim,
  markCompleted,
  markDead,
  markOutboxCompleted,
  publishDlq,
  reapStuck,
  scheduleRetry,
} from './outboxState';

export const WORKER_ID = 'worker-' + process.pid;

const eventSchema = z.object({
  eventId: z.string(),
  roomId: z.string().uuid(),
  transcriptR2Key: z.string(),
});

async function handleMessage(value: Buffer | null): Promise<void> {
  const raw = value ? value.toString() : '';
  let json: unknown = null;
  try {
    json = JSON.parse(raw);
  } catch {}
  const parsed = eventSchema.safeParse(json);
  if (!parsed.success) {
    console.error('Worker: unreadable message sent to the DLQ');
    await publishDlq('invalid', { reason: 'invalid_message', error: 'message is not a valid event', raw: raw.slice(0, 500) });
    return;
  }
  const { roomId } = parsed.data;

  const exists = await pool.query('SELECT 1 FROM rooms WHERE id = $1', [roomId]);
  if (exists.rowCount === 0) {
    console.log('Worker: room ' + roomId + ' no longer exists, skipping');
    return;
  }
  if (await alreadyDone(roomId)) {
    await markOutboxCompleted(roomId);
    console.log('Worker: room ' + roomId + ' is already done, skipping');
    return;
  }

  const c = await claim(roomId, WORKER_ID);
  if (!c) {
    console.log('Worker: room ' + roomId + ' is not claimable (taken, finished, or waiting for a retry), skipping');
    return;
  }

  console.log('Worker: room ' + roomId + ' attempt ' + c.attempts + '/' + c.maxAttempts + ' started');
  let failure: unknown = null;
  try {
    await processRoom({ roomId: c.roomId, transcriptKey: c.transcriptKey, attempt: c.attempts, maxAttempts: c.maxAttempts });
  } catch (err) {
    failure = err;
  }

  if (failure === null) {
    console.log('Worker: room ' + roomId + ' completed');
    return;
  }

  const message = failure instanceof Error ? failure.message : String(failure);
  if (failure instanceof PermanentError || c.attempts >= c.maxAttempts) {
    await markDead(c, message);
    console.error('Worker: room ' + roomId + ' failed for good: ' + message);
  } else {
    const delay = await scheduleRetry(c, message);
    console.log('Worker: room ' + roomId + ' will be retried in ' + delay + ' s (' + message + ')');
  }
}

export async function startAiWorker(): Promise<() => Promise<void>> {
  await ensureTopics();
  const consumer = createConsumer();
  await consumer.connect();
  await consumer.subscribe({ topic: env.kafka.topicFinalized, fromBeginning: true });

  await consumer.run({
    partitionsConsumedConcurrently: 1,
    eachMessage: async ({ message, heartbeat }) => {
      // Tells Kafka "still alive" while a long job runs.
      const timer = setInterval(() => {
        heartbeat().catch(() => {});
      }, workerCfg.heartbeatMs);
      try {
        await handleMessage(message.value);
      } finally {
        clearInterval(timer);
      }
    },
  });

  const reaper = setInterval(async () => {
    try {
      const r = await reapStuck();
      if (r.requeued > 0 || r.dead > 0) {
        console.log('Worker: recovered stuck jobs, requeued ' + r.requeued + ', dead ' + r.dead);
      }
    } catch (err) {
      console.error('Worker: stuck-job check failed:', err instanceof Error ? err.message : err);
    }
  }, workerCfg.reapEveryMs);

  return async () => {
    clearInterval(reaper);
    await consumer.disconnect();
    await disconnectProducer();
  };
}
