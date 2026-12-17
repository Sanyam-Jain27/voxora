import { redis } from '../db/redis';
import { pool } from '../db/pool';
import { matchmaking as cfg } from '../config/matchmaking';
import { AuthUser } from '../utils/token';
import { HttpError } from '../utils/errors';
import { findBestTopic } from './topicMatcher';
import { withTransaction, addParticipant } from './rooms';

export type QueueMode = 'ONE_ON_ONE' | 'GD';

export interface SearchInput {
  mode: QueueMode;
  isRated: boolean;
  durationMinutes: 10 | 20;
  topic?: string;
}

interface QueueEntry {
  userId: string;
  elo: number;
  joinedAt: number;
  lastSeen: number;
  topic: string | null;
  matchedTopicId: string | null;
  matchScore: number | null;
}

const BUCKETS_KEY = 'mm:buckets';
const entryKey = (id: string) => 'mm:u:' + id;
const resultKey = (id: string) => 'mm:res:' + id;

function bucketName(mode: QueueMode, isRated: boolean, durationMinutes: number): string {
  return 'mm:q:' + mode + ':' + (isRated ? 'rated' : 'casual') + ':' + durationMinutes;
}

function parseBucket(bucket: string) {
  const parts = bucket.split(':');
  return {
    mode: parts[2] as QueueMode,
    isRated: parts[3] === 'rated',
    durationMinutes: Number(parts[4]),
  };
}

// How far apart (in ELO) two players may be, after waiting this long.
function eloWindow(waitedMs: number, isRated: boolean): number {
  if (!isRated && !cfg.eloAppliesToCasual) return Infinity;
  const s = waitedMs / 1000;
  if (s <= cfg.holdSec) return cfg.baseWindow;
  const steps = Math.floor((s - cfg.holdSec) / cfg.stepSec) + 1;
  return Math.min(cfg.maxWindow, cfg.baseWindow + steps * cfg.stepElo);
}

async function assertNotInRoom(userId: string): Promise<void> {
  const r = await pool.query(
    'SELECT 1 FROM room_participants rp JOIN rooms r ON r.id = rp.room_id ' +
      "WHERE rp.user_id = $1 AND rp.left_at IS NULL AND r.call_status IN ('WAITING', 'ACTIVE') " +
      'AND (r.expires_at IS NULL OR r.expires_at > NOW()) LIMIT 1',
    [userId]
  );
  if (r.rowCount) {
    throw new HttpError(409, 'You are already in a room. Leave it before searching for a match');
  }
}

export async function getMatchStatus(userId: string): Promise<Record<string, unknown>> {
  const e = await redis.hgetall(entryKey(userId));
  if (e && e.bucket) {
    const now = Date.now();
    await redis.hset(entryKey(userId), 'lastSeen', String(now));
    const info = parseBucket(e.bucket);
    const waitedMs = now - Number(e.joinedAt);
    const w = eloWindow(waitedMs, info.isRated);
    return {
      status: 'searching',
      mode: info.mode,
      isRated: info.isRated,
      durationMinutes: info.durationMinutes,
      waitedSeconds: Math.floor(waitedMs / 1000),
      eloWindow: Number.isFinite(w) ? w : null,
    };
  }
  const raw = await redis.get(resultKey(userId));
  if (raw) return JSON.parse(raw);
  return { status: 'idle' };
}

export async function startSearch(user: AuthUser, input: SearchInput) {
  const existing = await redis.hgetall(entryKey(user.id));
  if (existing && existing.bucket) return getMatchStatus(user.id);

  await assertNotInRoom(user.id);

  const eloRes = await pool.query('SELECT elo_rating FROM users WHERE id = $1', [user.id]);
  if (eloRes.rowCount === 0) throw new HttpError(404, 'User not found');
  const elo: number = eloRes.rows[0].elo_rating;

  let topic: string | null = null;
  let matchedTopicId: string | null = null;
  let matchScore: number | null = null;
  if (input.topic) {
    topic = input.topic;
    const m = await findBestTopic(input.topic);
    if (m.matchedTopic) {
      matchedTopicId = m.matchedTopic.id;
      matchScore = m.matchScore;
    }
  }

  const bucket = bucketName(input.mode, input.isRated, input.durationMinutes);
  const now = Date.now();
  await redis
    .multi()
    .del(resultKey(user.id))
    .hset(entryKey(user.id), {
      bucket,
      elo: String(elo),
      joinedAt: String(now),
      lastSeen: String(now),
      topic: topic ?? '',
      matchedTopicId: matchedTopicId ?? '',
      matchScore: matchScore === null ? '' : String(matchScore),
    })
    .zadd(bucket, elo, user.id)
    .sadd(BUCKETS_KEY, bucket)
    .exec();

  try {
    await tryMatchBucket(bucket);
  } catch (err) {
    console.error('Matchmaker error after joining queue:', err);
  }
  return getMatchStatus(user.id);
}

export async function cancelSearch(userId: string): Promise<{ cancelled: boolean }> {
  const e = await redis.hgetall(entryKey(userId));
  if (!e || !e.bucket) return { cancelled: false };
  const removed = await redis.zrem(e.bucket, userId);
  if (removed === 0) {
    throw new HttpError(409, 'A match was just found for you. Check the match status');
  }
  await redis.del(entryKey(userId));
  return { cancelled: true };
}

async function dropEntry(bucket: string, userId: string, result: object | null): Promise<void> {
  const multi = redis.multi().zrem(bucket, userId).del(entryKey(userId));
  if (result) multi.set(resultKey(userId), JSON.stringify(result), 'EX', cfg.resultTtlSec);
  await multi.exec();
}

async function readQueue(bucket: string): Promise<QueueEntry[]> {
  const flat = await redis.zrange(bucket, 0, -1, 'WITHSCORES');
  if (flat.length === 0) return [];

  const ids: string[] = [];
  for (let i = 0; i < flat.length; i += 2) ids.push(flat[i]);

  const pipe = redis.pipeline();
  for (const id of ids) pipe.hgetall(entryKey(id));
  const rows = (await pipe.exec()) ?? [];

  const now = Date.now();
  const entries: QueueEntry[] = [];
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const data = rows[i]?.[1] as Record<string, string> | undefined;
    if (!data || !data.bucket) {
      await redis.zrem(bucket, id);
      continue;
    }
    const joinedAt = Number(data.joinedAt);
    const lastSeen = Number(data.lastSeen);
    if (now - joinedAt > cfg.timeoutSec * 1000) {
      await dropEntry(bucket, id, { status: 'timeout' });
      continue;
    }
    if (now - lastSeen > cfg.staleSec * 1000) {
      await dropEntry(bucket, id, null);
      continue;
    }
    entries.push({
      userId: id,
      elo: Number(data.elo),
      joinedAt,
      lastSeen,
      topic: data.topic || null,
      matchedTopicId: data.matchedTopicId || null,
      matchScore: data.matchScore ? Number(data.matchScore) : null,
    });
  }
  return entries;
}

// Takes all the players out of the queue in ONE step, or none of them.
// If someone cancelled a moment ago, nobody is taken and we try again later.
const CLAIM_SCRIPT = `
for i = 1, #ARGV do
  if not redis.call('ZSCORE', KEYS[1], ARGV[i]) then return 0 end
end
for i = 1, #ARGV do
  redis.call('ZREM', KEYS[1], ARGV[i])
end
return 1
`;

async function claim(bucket: string, ids: string[]): Promise<boolean> {
  const ok = await redis.eval(CLAIM_SCRIPT, 1, bucket, ...ids);
  return ok === 1;
}

async function createMatchedRoom(bucket: string, members: QueueEntry[]): Promise<string> {
  const info = parseBucket(bucket);
  const cap = info.mode === 'ONE_ON_ONE' ? 2 : 4;
  const host = members[0];
  const withTopic = members.find((m) => m.topic);

  return withTransaction(async (client) => {
    const ins = await client.query(
      'INSERT INTO rooms (host_user_id, mode, max_participants, duration_minutes, is_rated, ' +
        'topic, matched_topic_id, topic_match_score) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id',
      [
        host.userId,
        info.mode,
        cap,
        info.durationMinutes,
        info.isRated,
        withTopic?.topic ?? null,
        withTopic?.matchedTopicId ?? null,
        withTopic?.matchScore ?? null,
      ]
    );
    const roomId: string = ins.rows[0].id;
    for (const m of members) await addParticipant(client, roomId, m.userId);
    return roomId;
  });
}

export async function tryMatchBucket(bucket: string): Promise<number> {
  const info = parseBucket(bucket);
  const entries = await readQueue(bucket);
  if (entries.length < 2) return 0;

  const now = Date.now();
  const target = info.mode === 'ONE_ON_ONE' ? 2 : cfg.gdTarget;
  const win = (e: QueueEntry) => eloWindow(now - e.joinedAt, info.isRated);
  const compatible = (a: QueueEntry, b: QueueEntry) =>
    Math.abs(a.elo - b.elo) <= Math.min(win(a), win(b));

  // The player who has waited longest gets picked first.
  const sorted = [...entries].sort((a, b) => a.joinedAt - b.joinedAt);
  const used = new Set<string>();
  let created = 0;

  for (const seed of sorted) {
    if (used.has(seed.userId)) continue;

    const candidates = sorted
      .filter((e) => !used.has(e.userId) && e.userId !== seed.userId)
      .sort((a, b) => Math.abs(a.elo - seed.elo) - Math.abs(b.elo - seed.elo));

    const group: QueueEntry[] = [seed];
    for (const c of candidates) {
      if (group.length >= target) break;
      if (group.every((m) => compatible(m, c))) group.push(c);
    }

    const waitedSec = (now - seed.joinedAt) / 1000;
    const enough =
      group.length === target ||
      (info.mode === 'GD' && group.length >= cfg.gdMinPlayers && waitedSec >= cfg.gdFillAfterSec);
    if (!enough) continue;

    for (const m of group) used.add(m.userId);
    if (!(await claim(bucket, group.map((m) => m.userId)))) continue;

    try {
      const roomId = await createMatchedRoom(bucket, group);
      const payload = JSON.stringify({
        status: 'matched',
        roomId,
        matchedAt: new Date().toISOString(),
      });
      const multi = redis.multi();
      for (const m of group) {
        multi.set(resultKey(m.userId), payload, 'EX', cfg.resultTtlSec);
        multi.del(entryKey(m.userId));
      }
      await multi.exec();
      created++;
    } catch (err) {
      console.error('Matchmaker: could not create the room, putting players back:', err);
      const multi = redis.multi();
      for (const m of group) multi.zadd(bucket, m.elo, m.userId);
      await multi.exec();
    }
  }
  return created;
}

// Runs every couple of seconds so waiting players get matched as their ELO window widens.
export function startMatchmaker(): void {
  const timer = setInterval(async () => {
    try {
      const buckets = await redis.smembers(BUCKETS_KEY);
      for (const bucket of buckets) {
        await tryMatchBucket(bucket);
        if ((await redis.zcard(bucket)) === 0) {
          await redis.srem(BUCKETS_KEY, bucket);
          // Someone may have joined at this exact moment, so put the bucket back if needed.
          if ((await redis.zcard(bucket)) > 0) await redis.sadd(BUCKETS_KEY, bucket);
        }
      }
    } catch (err) {
      console.error('Matchmaker sweep error:', err);
    }
  }, cfg.sweepMs);
  timer.unref();
}
