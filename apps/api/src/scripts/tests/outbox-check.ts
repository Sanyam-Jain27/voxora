export {};
import './safety';
import { execSync } from 'child_process';
import { redis } from '../../db/redis';
import { pool } from '../../db/pool';
import { kafka } from '../../services/kafka';
import { env } from '../../config/env';
import { getText, deleteObject } from '../../services/storage';
import { triggerTranscriptFinalization } from '../../services/finalization';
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
    'SELECT id, status, attempts, max_attempts, transcript_r2_key, published_at FROM ai_outbox WHERE room_id = $1',
    [roomId]
  );
  return r.rows;
}

async function roomRow(roomId: string) {
  const r = await pool.query(
    'SELECT call_status, ai_status, ai_error_message, transcript_r2_key, ended_at IS NOT NULL AS has_end FROM rooms WHERE id = $1',
    [roomId]
  );
  return r.rows[0];
}

async function eloSame(roomId: string, expected: number): Promise<boolean> {
  const pc = await pool.query(
    'SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE elo_after = elo_before)::int AS same FROM room_participants WHERE room_id = $1',
    [roomId]
  );
  return pc.rows[0].total === expected && pc.rows[0].same === expected;
}

const msgsFor = (seen: Seen[], roomId: string) => seen.filter((m) => m.key === roomId);

async function startCollector(): Promise<{ seen: Seen[]; stop: () => Promise<void> }> {
  const consumer = kafka.consumer({
    groupId: 'voxora-outbox-check-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
  });
  const seen: Seen[] = [];
  await consumer.connect();
  await consumer.subscribe({ topic: env.kafka.topicFinalized, fromBeginning: true });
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

async function run() {
  await pool.query('DELETE FROM rooms');
  const alice = await login('alice@voxora.test');
  const bob = await login('bob@voxora.test');
  const snap = await pool.query(
    "SELECT id, elo_rating, total_rated_calls FROM users WHERE email LIKE '%@voxora.test' ORDER BY id"
  );
  const col = await startCollector();
  collectors.push(col);
  await sleep(3000);

  // ---------- 1. Normal flow ----------
  section('1. A finished call writes the outbox row in the same step');
  const rid1 = await makeRoom(alice, bob, { isRated: true, durationMinutes: 10, topic: 'Voting should be compulsory' });
  await redis.rpush(transcriptKey(rid1), seg(alice, 'Alice', 'Hello there.'), seg(bob, 'Bob', 'Hi, shall we start?'));
  let r = await api('POST', '/api/rooms/' + rid1 + '/end', alice.token, { reason: 'COMPLETED' });
  check('/end COMPLETED -> 200 and the room is COMPLETED', r.status === 200 && r.body?.room?.callStatus === 'COMPLETED', String(r.status));
  const key1 = keyOf(rid1);
  createdKeys.push(key1);

  let row = await roomRow(rid1);
  check('room: COMPLETED, transcript key set, ended_at set', row?.call_status === 'COMPLETED' && row?.transcript_r2_key === key1 && row?.has_end === true);
  check('room: ai_status is PENDING (the AI has not run yet) and no error', row?.ai_status === 'PENDING' && row?.ai_error_message === null, String(row?.ai_status));
  let ob = await outboxRows(rid1);
  check('exactly one outbox row for the room', ob.length === 1, String(ob.length));
  check('the outbox row has the same transcript key as the room', ob[0]?.transcript_r2_key === key1);
  check('the outbox row starts with attempts 0 and max_attempts 5', ob[0]?.attempts === 0 && ob[0]?.max_attempts === 5);
  check('the outbox row is PENDING, or already PUBLISHED by the relay', ['PENDING', 'PUBLISHED'].includes(ob[0]?.status), String(ob[0]?.status));

  const pub = await waitFor(async () => (await outboxRows(rid1))[0]?.status === 'PUBLISHED', 15);
  check('the relay publishes it within a few seconds', pub.ok, pub.seconds + ' s');
  ob = await outboxRows(rid1);
  check('published_at is set', ob[0]?.published_at !== null);

  const got = await waitFor(async () => msgsFor(col.seen, rid1).length >= 1, 20);
  check('a Kafka consumer receives the event', got.ok, got.seconds + ' s');
  const ev = msgsFor(col.seen, rid1)[0];
  check('the Kafka message key is the roomId (keeps one room in order)', ev?.key === rid1);
  check(
    'the event has eventId (= outbox id), roomId, transcriptR2Key and attempt 1',
    ev?.value?.eventId === ob[0]?.id && ev?.value?.roomId === rid1 && ev?.value?.transcriptR2Key === key1 && ev?.value?.attempt === 1,
    JSON.stringify(ev?.value)
  );

  await api('POST', '/api/rooms/' + rid1 + '/leave', alice.token);
  await api('POST', '/api/rooms/' + rid1 + '/end', bob.token, { reason: 'COMPLETED' });
  await sleep(3000);
  check('follow-up /leave and /end add no second outbox row', (await outboxRows(rid1)).length === 1);
  check('...and no second Kafka message', msgsFor(col.seen, rid1).length === 1, String(msgsFor(col.seen, rid1).length));
  const doc1 = JSON.parse(await getText(key1));
  check('the S3 transcript is intact (2 sentences)', doc1.segments?.length === 2);
  check('elo_after = elo_before still holds for both people', await eloSame(rid1, 2));

  // ---------- 2. Triggers at the same moment ----------
  section('2. Many triggers at the same moment');
  const rid2 = await makeRoom(alice, bob, { durationMinutes: 20 });
  await redis.rpush(transcriptKey(rid2), seg(alice, 'Alice', 'One sentence.'));
  const results = await Promise.all(Array.from({ length: 5 }, () => triggerTranscriptFinalization(rid2)));
  const statuses = results.map((x) => x.status);
  createdKeys.push(keyOf(rid2));
  check('5 triggers at once: exactly 1 finalizes', statuses.filter((s) => s === 'finalized').length === 1, JSON.stringify(statuses));
  check('only one outbox row exists', (await outboxRows(rid2)).length === 1);
  const got2 = await waitFor(async () => msgsFor(col.seen, rid2).length >= 1, 20);
  check('the event reaches Kafka', got2.ok);
  await sleep(3000);
  check('...exactly once', msgsFor(col.seen, rid2).length === 1, String(msgsFor(col.seen, rid2).length));

  // ---------- 3. Empty transcript, casual, finished by leaving ----------
  section('3. A casual call with no transcript');
  const rid3 = await makeRoom(alice, bob, { isRated: false, durationMinutes: 10 });
  r = await api('POST', '/api/rooms/' + rid3 + '/leave', bob.token);
  createdKeys.push(keyOf(rid3));
  check('leaving with one person left completes the call', r.status === 200 && r.body?.room?.callStatus === 'COMPLETED');
  row = await roomRow(rid3);
  check('ai_status is PENDING and an outbox row exists', row?.ai_status === 'PENDING' && (await outboxRows(rid3)).length === 1);
  const got3 = await waitFor(async () => msgsFor(col.seen, rid3).length >= 1, 20);
  check('the event reaches Kafka (the worker decides what to do with short calls)', got3.ok);
  const doc3 = JSON.parse(await getText(keyOf(rid3)));
  check('the saved transcript has segments: []', Array.isArray(doc3.segments) && doc3.segments.length === 0);

  // ---------- 4. Rooms that never ran ----------
  section('4. Rooms that never ran create no outbox row');
  const rid4 = await makeRoom(alice, null);
  await api('POST', '/api/rooms/' + rid4 + '/end', alice.token, { reason: 'CANCELLED' });
  check('a cancelled room has no outbox row', (await outboxRows(rid4)).length === 0);
  const rid5 = await makeRoom(alice, null);
  const f5 = await triggerTranscriptFinalization(rid5);
  check('a room that never started is skipped, no outbox row', f5.status === 'skipped' && (await outboxRows(rid5)).length === 0, JSON.stringify(f5));

  // ---------- 5. Kafka is down ----------
  section('5. Kafka is down: the event must not be lost');
  console.log('      (stopping Kafka for a moment, this part takes about a minute...)');
  execSync('docker stop voxora_kafka', { stdio: 'ignore' });
  let rid6 = '';
  try {
    rid6 = await makeRoom(alice, bob, { isRated: true, durationMinutes: 10 });
    await redis.rpush(transcriptKey(rid6), seg(alice, 'Alice', 'Said while Kafka was down.'));
    r = await api('POST', '/api/rooms/' + rid6 + '/end', alice.token, { reason: 'COMPLETED' });
    createdKeys.push(keyOf(rid6));
    check('with Kafka down, /end still works (200, COMPLETED)', r.status === 200 && r.body?.room?.callStatus === 'COMPLETED', String(r.status));
    await sleep(4000);
    const waiting = await outboxRows(rid6);
    check('the outbox row waits as PENDING (nothing lost, nothing published)', waiting.length === 1 && waiting[0].status === 'PENDING', JSON.stringify(waiting.map((x) => x.status)));
  } finally {
    execSync('docker start voxora_kafka', { stdio: 'ignore' });
  }
  console.log('      (Kafka restarted, waiting for the relay to catch up...)');
  const caught = await waitFor(async () => (await outboxRows(rid6))[0]?.status === 'PUBLISHED', 120);
  check('after Kafka is back, the relay publishes the waiting event', caught.ok, caught.seconds + ' s');
  const col2 = await startCollector();
  collectors.push(col2);
  const got6 = await waitFor(async () => msgsFor(col2.seen, rid6).length >= 1, 45);
  check('a fresh consumer receives it', got6.ok, got6.seconds + ' s');
  await sleep(2000);
  check('...exactly once', msgsFor(col2.seen, rid6).length === 1, String(msgsFor(col2.seen, rid6).length));

  // ---------- ELO ----------
  section('6. ELO is still untouched');
  const after = await pool.query(
    "SELECT id, elo_rating, total_rated_calls FROM users WHERE email LIKE '%@voxora.test' ORDER BY id"
  );
  const unchanged = snap.rows.every((b) => {
    const x = after.rows.find((u) => u.id === b.id);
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
    try {
      execSync('docker start voxora_kafka', { stdio: 'ignore' });
    } catch {}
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
    await pool.end();
    redis.disconnect();
  }
  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed === 0 ? 0 : 1);
}

main();
