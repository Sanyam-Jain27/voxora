export {};
import './safety';
import { randomUUID } from 'crypto';
import { redis } from '../../db/redis';
import { pool } from '../../db/pool';
import { kafka, getProducer, disconnectProducer } from '../../services/kafka';
import { env } from '../../config/env';
import { putJson, deleteObject } from '../../services/storage';
import { claim } from '../../services/outboxState';
import { transcriptKey } from '../../utils/redisKeys';

const BASE = 'http://localhost:' + (process.env.PORT || 4000);
let passed = 0;
let failed = 0;
const createdKeys: string[] = [];
const collectors: { stop: () => Promise<void> }[] = [];

type User = { token: string; id: string };
type Seen = { key: string | null; value: any };

function section(title: string) {
  console.log('\n== ' + title + ' ==');
}

function check(name: string, ok: boolean, detail = '') {
  if (ok) {
    passed++;
    console.log('PASS  ' + name);
  } else {
    failed++;
    console.log('FAIL  ' + name + (detail ? '  -> ' + detail : ''));
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function api(method: string, path: string, token: string | null, body?: unknown) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json: any = null;
  try {
    json = await res.json();
  } catch {}
  return { status: res.status, body: json };
}

async function login(email: string): Promise<User> {
  const r = await api('POST', '/api/auth/login', null, { email, password: 'Test@1234' });
  return { token: r.body?.token, id: r.body?.user?.id };
}

async function waitFor(fn: () => Promise<boolean>, maxSec: number): Promise<{ ok: boolean; seconds: number }> {
  const start = Date.now();
  while ((Date.now() - start) / 1000 < maxSec) {
    if (await fn()) return { ok: true, seconds: Math.round((Date.now() - start) / 1000) };
    await sleep(500);
  }
  return { ok: false, seconds: Math.round((Date.now() - start) / 1000) };
}

async function makeRoom(host: User, guest: User | null, extra: object = {}): Promise<string> {
  const c = await api('POST', '/api/rooms', host.token, {
    mode: 'ONE_ON_ONE',
    isRated: false,
    durationMinutes: 10,
    ...extra,
  });
  const id = c.body.room.id as string;
  if (guest) await api('POST', '/api/rooms/' + id + '/join', guest.token);
  return id;
}

const seg = (u: User, name: string, text: string) =>
  JSON.stringify({ userId: u.id, displayName: name, text, timestamp: new Date().toISOString(), isFinal: true });

const keyOf = (id: string) => 'transcripts/' + id + '/transcript.json';

async function outboxRows(roomId: string) {
  const r = await pool.query(
    'SELECT id, status, attempts, max_attempts, last_error, locked_by, updated_at::text AS updated_at FROM ai_outbox WHERE room_id = $1',
    [roomId]
  );
  return r.rows;
}

async function roomRow(roomId: string) {
  const r = await pool.query('SELECT ai_status, ai_error_message FROM rooms WHERE id = $1', [roomId]);
  return r.rows[0];
}

const statusIs = (roomId: string, status: string) => async () => (await outboxRows(roomId))[0]?.status === status;

const msgsFor = (seen: Seen[], roomId: string) => seen.filter((m) => m.key === roomId);

async function startCollector(topic: string): Promise<{ seen: Seen[]; stop: () => Promise<void> }> {
  const consumer = kafka.consumer({
    groupId: 'voxora-worker-check-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
  });
  const seen: Seen[] = [];
  await consumer.connect();
  await consumer.subscribe({ topic, fromBeginning: true });
  await consumer.run({
    eachMessage: async ({ message }) => {
      let value: any = null;
      try {
        value = JSON.parse(message.value ? message.value.toString() : 'null');
      } catch {}
      seen.push({ key: message.key ? message.key.toString() : null, value });
    },
  });
  return { seen, stop: () => consumer.disconnect() };
}

async function publish(topic: string, key: string, value: string) {
  const producer = await getProducer();
  await producer.send({ topic, messages: [{ key, value }] });
}

async function finishRoom(alice: User, bob: User, topic: string | undefined, withSpeech: boolean): Promise<string> {
  const id = await makeRoom(alice, bob, { isRated: true, durationMinutes: 10, ...(topic ? { topic } : {}) });
  if (withSpeech) {
    await redis.rpush(transcriptKey(id), seg(alice, 'Alice', 'Hello there.'), seg(bob, 'Bob', 'Hi, shall we start?'));
  }
  await api('POST', '/api/rooms/' + id + '/end', alice.token, { reason: 'COMPLETED' });
  createdKeys.push(keyOf(id));
  return id;
}

// A room whose worker "crashed" an hour ago while processing.
async function insertStuck(attempts: number): Promise<string> {
  const id = randomUUID();
  const key = keyOf(id);
  await putJson(key, {
    schemaVersion: 1,
    roomId: id,
    mode: 'ONE_ON_ONE',
    isRated: false,
    durationMinutes: 10,
    topic: null,
    matchedTopic: null,
    startedAt: null,
    finalizedAt: new Date().toISOString(),
    participants: [],
    segments: [],
  });
  createdKeys.push(key);
  await pool.query(
    "INSERT INTO rooms (id, mode, max_participants, duration_minutes, call_status, transcript_r2_key, ai_status) " +
      "VALUES ($1, 'ONE_ON_ONE', 2, 10, 'COMPLETED', $2, 'PENDING')",
    [id, key]
  );
  await pool.query(
    "INSERT INTO ai_outbox (room_id, transcript_r2_key, status, attempts, locked_at, locked_by) " +
      "VALUES ($1, $2, 'PROCESSING', $3, NOW() - INTERVAL '1 hour', 'crashed-worker')",
    [id, key, attempts]
  );
  return id;
}

async function run() {
  const health = await api('GET', '/health', null);
  if (health.status !== 200) throw new Error('The API is not running on port 4000 (terminal 1)');
  await pool.query('DELETE FROM rooms');
  const alice = await login('alice@voxora.test');
  const bob = await login('bob@voxora.test');
  const snap = await pool.query(
    "SELECT id, elo_rating, total_rated_calls FROM users WHERE email LIKE '%@voxora.test' ORDER BY id"
  );
  const dlq = await startCollector(env.kafka.topicDlq);
  collectors.push(dlq);
  await sleep(3000);

  // ---------- 1. Normal job ----------
  section('1. A normal job: claim, process, complete');
  const r1 = await finishRoom(alice, bob, 'Voting should be compulsory', true);
  const done1 = await waitFor(statusIs(r1, 'COMPLETED'), 30);
  check('the worker completes the job (is the worker running in terminal 3?)', done1.ok, done1.seconds + ' s');
  let ob = (await outboxRows(r1))[0];
  check('outbox row is COMPLETED after exactly 1 attempt', ob?.status === 'COMPLETED' && ob?.attempts === 1, JSON.stringify(ob));
  check('the row records which worker took it', String(ob?.locked_by).startsWith('worker-'), String(ob?.locked_by));
  let rr = await roomRow(r1);
  check('rooms.ai_status is COMPLETED with no error', rr?.ai_status === 'COMPLETED' && rr?.ai_error_message === null);

  // ---------- 2. Duplicates ----------
  section('2. Duplicate Kafka messages do nothing');
  const before = (await outboxRows(r1))[0];
  const event = JSON.stringify({ eventId: before.id, roomId: r1, transcriptR2Key: keyOf(r1), attempt: 1 });
  for (let i = 0; i < 3; i++) await publish(env.kafka.topicFinalized, r1, event);
  await sleep(5000);
  const after = (await outboxRows(r1))[0];
  check('3 duplicate messages: attempts still 1, still COMPLETED', after?.attempts === 1 && after?.status === 'COMPLETED', JSON.stringify(after));
  check('...and the row was not touched (same updated_at)', after?.updated_at === before?.updated_at);

  const raceRoom = randomUUID();
  await pool.query(
    "INSERT INTO rooms (id, mode, max_participants, duration_minutes, call_status, transcript_r2_key, ai_status) " +
      "VALUES ($1, 'ONE_ON_ONE', 2, 10, 'COMPLETED', $2, 'PENDING')",
    [raceRoom, keyOf(raceRoom)]
  );
  await pool.query(
    "INSERT INTO ai_outbox (room_id, transcript_r2_key, status, published_at) VALUES ($1, $2, 'PUBLISHED', NOW())",
    [raceRoom, keyOf(raceRoom)]
  );
  const claims = await Promise.all(Array.from({ length: 6 }, (_, i) => claim(raceRoom, 'test-worker-' + i)));
  check('6 workers claim the same job at the same moment: exactly 1 wins', claims.filter(Boolean).length === 1, String(claims.filter(Boolean).length));
  const raced = (await outboxRows(raceRoom))[0];
  check('...and the row is PROCESSING with attempts 1', raced?.status === 'PROCESSING' && raced?.attempts === 1);

  // ---------- 3. Temporary error ----------
  section('3. A temporary error is retried');
  const r3 = await finishRoom(alice, bob, '__FAIL_ONCE__ demo', true);
  const done3 = await waitFor(statusIs(r3, 'COMPLETED'), 40);
  ob = (await outboxRows(r3))[0];
  check('it fails once, is retried, and then completes', done3.ok && ob?.attempts === 2, JSON.stringify(ob));
  check('the first error was recorded in last_error', String(ob?.last_error).includes('simulated temporary error'), String(ob?.last_error));
  rr = await roomRow(r3);
  check('rooms.ai_status is COMPLETED in the end', rr?.ai_status === 'COMPLETED' && rr?.ai_error_message === null);

  // ---------- 4. Permanent error ----------
  section('4. A permanent error goes straight to DEAD');
  const r4 = await finishRoom(alice, bob, '__FAIL_PERMANENT__ demo', true);
  const dead4 = await waitFor(statusIs(r4, 'DEAD'), 30);
  ob = (await outboxRows(r4))[0];
  check('the job is DEAD after 1 attempt (no retries)', dead4.ok && ob?.attempts === 1, JSON.stringify(ob));
  rr = await roomRow(r4);
  check('rooms.ai_status FAILED with a short ai_error_message', rr?.ai_status === 'FAILED' && String(rr?.ai_error_message).includes('simulated permanent failure'), JSON.stringify(rr));
  const dlq4 = await waitFor(async () => msgsFor(dlq.seen, r4).length >= 1, 15);
  check('a message for it arrives in the DLQ topic', dlq4.ok);
  check('...with the room, the number of attempts and the error', msgsFor(dlq.seen, r4)[0]?.value?.roomId === r4 && msgsFor(dlq.seen, r4)[0]?.value?.attempts === 1 && String(msgsFor(dlq.seen, r4)[0]?.value?.error).includes('simulated permanent failure'));

  // ---------- 5. Attempts run out ----------
  section('5. A job that always fails is retried, then goes DEAD');
  console.log('      (5 attempts with 1-second waits, about 15 seconds...)');
  const r5 = await finishRoom(alice, bob, '__FAIL_ALWAYS__ demo', true);
  const dead5 = await waitFor(statusIs(r5, 'DEAD'), 90);
  ob = (await outboxRows(r5))[0];
  check('after 5 attempts the job is DEAD', dead5.ok && ob?.attempts === 5 && ob?.max_attempts === 5, JSON.stringify(ob));
  rr = await roomRow(r5);
  check('rooms.ai_status FAILED with the error text', rr?.ai_status === 'FAILED' && String(rr?.ai_error_message).includes('simulated provider outage'), JSON.stringify(rr));
  const dlq5 = await waitFor(async () => msgsFor(dlq.seen, r5).length >= 1, 15);
  check('the DLQ message says 5 attempts', dlq5.ok && msgsFor(dlq.seen, r5)[0]?.value?.attempts === 5);

  // ---------- 6. Short call ----------
  section('6. A call with no speech');
  const r6 = await finishRoom(alice, bob, undefined, false);
  const done6 = await waitFor(statusIs(r6, 'COMPLETED'), 30);
  check('an empty transcript is handled and completes', done6.ok, done6.seconds + ' s');

  // ---------- 7. Bad messages ----------
  section('7. Unreadable and unknown messages');
  const marker = 'garbage-' + Date.now();
  await publish(env.kafka.topicFinalized, 'garbage', marker);
  const gotG = await waitFor(
    async () => dlq.seen.some((m) => m.value?.reason === 'invalid_message' && String(m.value?.raw).includes(marker)),
    20
  );
  check('an unreadable message goes to the DLQ', gotG.ok);
  const ghost = randomUUID();
  await publish(
    env.kafka.topicFinalized,
    ghost,
    JSON.stringify({ eventId: randomUUID(), roomId: ghost, transcriptR2Key: keyOf(ghost), attempt: 1 })
  );
  await sleep(4000);
  check('an event for a room that does not exist is ignored', (await outboxRows(ghost)).length === 0 && msgsFor(dlq.seen, ghost).length === 0);
  const r7 = await finishRoom(alice, bob, 'Voting should be compulsory', true);
  const done7 = await waitFor(statusIs(r7, 'COMPLETED'), 30);
  check('the worker kept running and handled the next job', done7.ok, done7.seconds + ' s');

  // ---------- 8. Crashed workers ----------
  section('8. A worker that crashed while processing');
  const s1 = await insertStuck(1);
  const doneS1 = await waitFor(statusIs(s1, 'COMPLETED'), 40);
  ob = (await outboxRows(s1))[0];
  check('a stuck job with attempts left is requeued and completed', doneS1.ok && ob?.attempts === 2, JSON.stringify(ob));
  check('...and last_error explains why', String(ob?.last_error).includes('did not finish'), String(ob?.last_error));
  const s2 = await insertStuck(5);
  const deadS2 = await waitFor(statusIs(s2, 'DEAD'), 30);
  check('a stuck job with no attempts left becomes DEAD', deadS2.ok);
  rr = await roomRow(s2);
  check('...the room is FAILED with an error message', rr?.ai_status === 'FAILED' && !!rr?.ai_error_message, JSON.stringify(rr));
  const dlqS2 = await waitFor(async () => msgsFor(dlq.seen, s2).length >= 1, 15);
  check('...and the DLQ has a "stuck" message', dlqS2.ok && msgsFor(dlq.seen, s2)[0]?.value?.reason === 'stuck');

  // ---------- ELO ----------
  section('9. ELO is still untouched');
  const afterUsers = await pool.query(
    "SELECT id, elo_rating, total_rated_calls FROM users WHERE email LIKE '%@voxora.test' ORDER BY id"
  );
  const unchanged = snap.rows.every((b) => {
    const x = afterUsers.rows.find((u) => u.id === b.id);
    return !!x && x.elo_rating === b.elo_rating && x.total_rated_calls === b.total_rated_calls;
  });
  check('every user: elo_rating and total_rated_calls unchanged', unchanged);
}

async function main() {
  try {
    await run();
  } catch (err) {
    failed++;
    console.error('Test crashed:', err);
  } finally {
    for (const c of collectors) {
      try {
        await c.stop();
      } catch {}
    }
    for (const k of createdKeys) {
      try {
        await deleteObject(k);
      } catch {}
    }
    try {
      await pool.query('DELETE FROM rooms');
    } catch (err) {
      console.error('Cleanup problem:', err);
    }
    try {
      await disconnectProducer();
    } catch {}
    await pool.end();
    redis.disconnect();
  }
  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed === 0 ? 0 : 1);
}

main();
