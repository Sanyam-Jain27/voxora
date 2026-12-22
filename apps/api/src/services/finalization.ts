import { randomUUID } from 'crypto';
import { pool } from '../db/pool';
import { redis } from '../db/redis';
import { putJson } from './storage';
import { notifyRoomEnded } from '../sockets/registry';
import { withTransaction } from './rooms';
import { transcriptKey, finalizeLockKey } from '../utils/redisKeys';

export type FinalizeStatus =
  | 'finalized'
  | 'already_done'
  | 'in_progress'
  | 'skipped'
  | 'not_found'
  | 'failed';

export interface FinalizeResult {
  status: FinalizeStatus;
  transcriptKey?: string;
  segmentCount?: number;
}

const LOCK_TTL_SEC = 60;

// Deletes the lock only if it still holds OUR token (never someone else's lock).
const UNLOCK_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const transcriptObjectKey = (roomId: string) => 'transcripts/' + roomId + '/transcript.json';

// Someone else holds the lock: wait a little for them to finish.
async function waitForOtherFinalizer(roomId: string, waitMs: number): Promise<FinalizeResult> {
  try {
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      await sleep(150);
      const r = await pool.query('SELECT transcript_r2_key FROM rooms WHERE id = $1', [roomId]);
      const key = r.rows[0]?.transcript_r2_key;
      if (key) return { status: 'already_done', transcriptKey: key };
    }
  } catch (err) {
    console.error('Finalization: error while waiting for the other finalizer:', err);
  }
  return { status: 'in_progress' };
}

async function recordFailure(roomId: string, err: unknown): Promise<void> {
  const message = (err instanceof Error ? err.message : String(err)).slice(0, 500);
  try {
    await pool.query(
      "UPDATE rooms SET ai_status = 'FAILED', ai_error_message = $2 " +
        'WHERE id = $1 AND transcript_r2_key IS NULL',
      [roomId, message]
    );
  } catch (dbErr) {
    console.error('Finalization: could not record the failure:', dbErr);
  }
}

export async function triggerTranscriptFinalization(
  roomId: string,
  opts: { waitMs?: number; reason?: 'completed' | 'time_expired' } = {}
): Promise<FinalizeResult> {
  const lockKey = finalizeLockKey(roomId);
  const token = randomUUID();

  let locked: string | null;
  try {
    locked = await redis.set(lockKey, token, 'EX', LOCK_TTL_SEC, 'NX');
  } catch (err) {
    console.error('Finalization: could not reach Redis for the lock:', err);
    return { status: 'failed' };
  }
  if (locked !== 'OK') return waitForOtherFinalizer(roomId, opts.waitMs ?? 5000);

  try {
    return await finalizeWithLock(roomId, opts.reason ?? 'completed');
  } catch (err) {
    console.error('Finalization failed for room ' + roomId + ':', err);
    await recordFailure(roomId, err);
    return { status: 'failed' };
  } finally {
    try {
      await redis.eval(UNLOCK_SCRIPT, 1, lockKey, token);
    } catch (err) {
      console.error('Finalization: could not release the lock:', err);
    }
  }
}

async function finalizeWithLock(
  roomId: string,
  reason: 'completed' | 'time_expired'
): Promise<FinalizeResult> {
  const roomRes = await pool.query(
    'SELECT r.id, r.mode, r.is_rated, r.duration_minutes, r.topic, r.topic_match_score, ' +
      'r.call_status, r.started_at, r.transcript_r2_key, ' +
      't.id AS topic_id, t.title AS topic_title, t.category AS topic_category ' +
      'FROM rooms r LEFT JOIN topics t ON t.id = r.matched_topic_id WHERE r.id = $1',
    [roomId]
  );
  if (roomRes.rowCount === 0) return { status: 'not_found' };
  const room = roomRes.rows[0];

  // Already done earlier: nothing to do.
  if (room.transcript_r2_key) {
    return { status: 'already_done', transcriptKey: room.transcript_r2_key };
  }
  // Never started, or cancelled: there is no call to save.
  if (room.call_status === 'WAITING' || room.call_status === 'ENDED') {
    return { status: 'skipped' };
  }

  const partRes = await pool.query(
    'SELECT rp.user_id, u.display_name, rp.elo_before, rp.joined_at, rp.left_at ' +
      'FROM room_participants rp JOIN users u ON u.id = rp.user_id ' +
      'WHERE rp.room_id = $1 ORDER BY rp.joined_at',
    [roomId]
  );

  const raw = await redis.lrange(transcriptKey(roomId), 0, -1);
  const segments: unknown[] = [];
  for (const item of raw) {
    try {
      segments.push(JSON.parse(item));
    } catch {
      console.error('Finalization: skipped an unreadable transcript line in room ' + roomId);
    }
  }

  const finalizedAt = new Date().toISOString();
  const objectKey = transcriptObjectKey(roomId);
  const score = room.topic_match_score === null ? null : Number(room.topic_match_score);

  const doc = {
    schemaVersion: 1,
    roomId,
    mode: room.mode,
    isRated: room.is_rated,
    durationMinutes: room.duration_minutes,
    topic: room.topic ?? null,
    matchedTopic: room.topic_id
      ? { id: room.topic_id, title: room.topic_title, category: room.topic_category, matchScore: score }
      : null,
    startedAt: room.started_at,
    finalizedAt,
    participants: partRes.rows.map((p) => ({
      userId: p.user_id,
      displayName: p.display_name,
      eloBefore: p.elo_before,
      eloAfter: p.elo_before,
      joinedAt: p.joined_at,
      leftAt: p.left_at ?? finalizedAt,
    })),
    segments,
  };

  // Upload first. If this throws, the database is untouched and the room can be retried.
  await putJson(objectKey, doc);

  const committed = await withTransaction(async (client) => {
    const lock = await client.query(
      'SELECT transcript_r2_key FROM rooms WHERE id = $1 FOR UPDATE',
      [roomId]
    );
    if (lock.rows[0]?.transcript_r2_key) return false;

    await client.query(
      "UPDATE rooms SET call_status = 'COMPLETED', ended_at = NOW(), transcript_r2_key = $2, " +
        "ai_status = 'PENDING', ai_error_message = NULL WHERE id = $1",
      [roomId, objectKey]
    );
    // ELO stays exactly as it was when people joined.
    await client.query(
      'UPDATE room_participants SET elo_after = elo_before, left_at = COALESCE(left_at, NOW()) ' +
        'WHERE room_id = $1',
      [roomId]
    );
    await client.query(
      'INSERT INTO ai_outbox (room_id, transcript_r2_key, status) VALUES ($1, $2, $3) ' +
        'ON CONFLICT (room_id) DO NOTHING',
      [roomId, objectKey, 'PENDING']
    );
    return true;
  });

  await redis.del(transcriptKey(roomId));
  if (committed) await notifyRoomEnded(roomId, reason);

  if (!committed) return { status: 'already_done', transcriptKey: objectKey };
  return { status: 'finalized', transcriptKey: objectKey, segmentCount: segments.length };
}
