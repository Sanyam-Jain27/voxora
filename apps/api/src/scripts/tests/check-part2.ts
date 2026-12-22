export {};
import './safety';
import { execSync } from 'child_process';
import { redis } from '../../db/redis';
import { pool } from '../../db/pool';
import { kafka, getProducer, disconnectProducer } from '../../services/kafka';
import { env } from '../../config/env';
import { deleteObject } from '../../services/storage';
import { computeElo } from '../../services/ai/elo';
import { transcriptKey } from '../../utils/redisKeys';
import { realSegments } from './sampleCalls';

const BROKEN = process.argv.includes('--broken');
const BASE = 'http://localhost:' + (process.env.PORT || 4000);
let passed = 0;
let failed = 0;
const createdKeys: string[] = [];
const createdRooms: string[] = [];
const collectors: { stop: () => Promise<void> }[] = [];

type User = { token: string; id: string };
type Seen = { key: string | null; value: any };

function check(name: string, ok: boolean, detail = '') {
  if (ok) {
    passed++;
    console.log('PASS  ' + name);
  } else {
    failed++;
    console.log('FAIL  ' + name + (detail ? '  -> ' + detail : ''));
  }
}
const info = (msg: string) => console.log('INFO  ' + msg);
const section = (t: string) => console.log('\n== ' + t + ' ==');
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
    await sleep(1000);
  }
  return { ok: false, seconds: Math.round((Date.now() - start) / 1000) };
}

// Creates a room, adds the guests, fills the Redis buffer, and ends the call.
async function finishCall(host: User, guests: User[], rated: boolean, segments: object[]): Promise<string> {
  const c = await api('POST', '/api/rooms', host.token, {
    mode: 'GD',
    isRated: rated,
    durationMinutes: 10,
    topic: 'Soft skills matter more than technical skills',
  });
  const id = c.body.room.id as string;
  createdRooms.push(id);
  createdKeys.push('transcripts/' + id + '/transcript.json');
  for (const g of guests) await api('POST', '/api/rooms/' + id + '/join', g.token);
  await redis.rpush(transcriptKey(id), ...segments.map((s) => JSON.stringify(s)));
  await api('POST', '/api/rooms/' + id + '/end', host.token, { reason: 'COMPLETED' });
  return id;
}

const waitAi = (roomId: string, sec: number) =>
  waitFor(async () => {
    const r = await pool.query('SELECT ai_status FROM rooms WHERE id = $1', [roomId]);
    return ['COMPLETED', 'FAILED'].includes(r.rows[0]?.ai_status);
  }, sec);

const userRow = async (id: string) => (await pool.query('SELECT elo_rating, total_rated_calls FROM users WHERE id = $1', [id])).rows[0];
const partRow = async (roomId: string, id: string) =>
  (await pool.query('SELECT elo_before, elo_after FROM room_participants WHERE room_id = $1 AND user_id = $2', [roomId, id])).rows[0];
const count = async (table: string, roomId: string) =>
  (await pool.query('SELECT COUNT(*)::int AS n FROM ' + table + ' WHERE room_id = $1', [roomId])).rows[0].n as number;

async function outboxRows(roomId: string) {
  const r = await pool.query(
    'SELECT id, status, attempts, transcript_r2_key, published_at, last_error, updated_at::text AS updated_at FROM ai_outbox WHERE room_id = $1',
    [roomId]
  );
  return r.rows;
}

async function roomState(roomId: string) {
  const r = await pool.query('SELECT call_status, ai_status, ai_error_message, transcript_r2_key FROM rooms WHERE id = $1', [roomId]);
  return r.rows[0];
}

const msgsFor = (seen: Seen[], roomId: string) => seen.filter((m) => m.key === roomId);

async function startCollector(topic: string): Promise<{ seen: Seen[]; stop: () => Promise<void> }> {
  const consumer = kafka.consumer({
    groupId: 'voxora-part2-check-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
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

// Everything that must NOT change when a duplicate message arrives.
async function stateSnapshot(roomId: string, ids: string[]): Promise<string> {
  const ob = (await outboxRows(roomId))[0];
  const users = (await pool.query('SELECT id, elo_rating, total_rated_calls FROM users WHERE id = ANY($1::uuid[]) ORDER BY id', [ids])).rows;
  const mem = (await pool.query('SELECT user_id, updated_at::text AS u FROM user_ai_memory WHERE user_id = ANY($1::uuid[]) ORDER BY user_id', [ids])).rows;
  const counts = [
    await count('room_ai_reports', roomId),
    await count('user_room_feedback', roomId),
    await count('user_revision_notes', roomId),
    await count('room_mcqs', roomId),
  ];
  return JSON.stringify({ ob: { status: ob.status, attempts: ob.attempts, updated_at: ob.updated_at }, users, mem, counts });
}

async function runNormal() {
  const alice = await login('alice@voxora.test');
  const bob = await login('bob@voxora.test');
  const carol = await login('carol@voxora.test');
  const dave = await login('dave@voxora.test');
  const crew = [alice.id, bob.id, carol.id];
  const segs = realSegments({ alice: alice.id, bob: bob.id, carol: carol.id });
  const short = segs.filter((s) => s.userId !== carol.id).slice(0, 4);

  await pool.query('UPDATE users SET elo_rating = 1200, total_rated_calls = 0 WHERE id = ANY($1::uuid[])', [crew]);
  await pool.query('DELETE FROM user_ai_memory WHERE user_id = ANY($1::uuid[])', [crew]);
  await pool.query('DELETE FROM user_revision_notes WHERE user_id = ANY($1::uuid[])', [crew]);
  const col = await startCollector(env.kafka.topicFinalized);
  collectors.push(col);
  await sleep(3000);

  // ---------- 1 ----------
  section('1. A rated 3-person call with the real AI, through the whole chain');
  console.log('      (about 20 to 90 seconds)');
  const r1 = await finishCall(alice, [bob, carol], true, segs);
  const st0 = await roomState(r1);
  const ob0 = await outboxRows(r1);
  check('finishing the call wrote COMPLETED and the outbox row together', st0.call_status === 'COMPLETED' && ob0.length === 1 && ob0[0].transcript_r2_key === st0.transcript_r2_key, JSON.stringify([st0.call_status, ob0.length]));
  const w1 = await waitAi(r1, 240);
  const st1 = await roomState(r1);
  if (!w1.ok || st1.ai_status !== 'COMPLETED') {
    check('the AI job completed (are the API and the worker running from the production build?)', false, JSON.stringify(st1));
    return;
  }
  check('the AI job completed', true);
  info('seconds from "call ended" to "saved": about ' + w1.seconds);

  const ob1 = (await outboxRows(r1))[0];
  check('the outbox row ended COMPLETED after ' + ob1.attempts + ' attempt(s)', ob1.status === 'COMPLETED' && ob1.attempts >= 1 && ob1.attempts <= 5 && ob1.published_at !== null, JSON.stringify(ob1));
  if (ob1.attempts > 1) info('the first attempt failed and was retried by design, reason: ' + ob1.last_error);
  await waitFor(async () => msgsFor(col.seen, r1).length >= 1, 20);
  await sleep(2000);
  const k1 = msgsFor(col.seen, r1);
  check('one Kafka message per attempt (' + ob1.attempts + '), all keyed by the roomId with the same eventId', k1.length === ob1.attempts && k1.every((m) => m.key === r1 && m.value?.eventId === ob1.id) && k1.map((m) => m.value?.attempt).join() === Array.from({ length: ob1.attempts }, (_, i) => i + 1).join(), JSON.stringify(k1.map((m) => m.value?.attempt)));

  const rep = (await pool.query('SELECT provider, model, prompt_version, insufficient_speech, critic_retries FROM room_ai_reports WHERE room_id = $1', [r1])).rows[0];
  check('a report was saved with provider, model and prompt version', !!rep?.provider && !!rep?.model && rep?.prompt_version === 'v1' && rep?.insufficient_speech === false);
  check('at most 1 critic retry', rep?.critic_retries <= 1, String(rep?.critic_retries));
  const fb = (await pool.query('SELECT user_id, communication_score AS c, domain_score AS d, overall_score AS o FROM user_room_feedback WHERE room_id = $1', [r1])).rows;
  check('feedback for all 3 people, overall = 50% communication + 50% content', fb.length === 3 && fb.every((x) => x.o === Math.round(0.5 * x.c + 0.5 * x.d)));
  check('3 revision notes and the learner memory for all 3', (await count('user_revision_notes', r1)) === 3 && (await pool.query('SELECT COUNT(*)::int AS n FROM user_ai_memory WHERE last_room_id = $1', [r1])).rows[0].n === 3);
  const mcqs = (await pool.query('SELECT user_id FROM room_mcqs WHERE room_id = $1', [r1])).rows;
  check('questions saved: shared ones, and personal ones for every person', mcqs.some((m) => m.user_id === null) && crew.every((id) => mcqs.some((m) => m.user_id === id)), String(mcqs.length));

  const expected = computeElo(fb.map((x) => ({ userId: x.user_id as string, rating: 1200, score: x.o as number })));
  let eloOk = true;
  for (const e of expected) {
    const u = await userRow(e.userId);
    const p = await partRow(r1, e.userId);
    if (u.elo_rating !== e.after || u.total_rated_calls !== 1 || p.elo_before !== 1200 || p.elo_after !== e.after) eloOk = false;
  }
  check('ELO in the database equals the formula applied to the saved scores', eloOk, JSON.stringify(expected.map((e) => e.delta)));
  info('ELO changes: ' + expected.map((e) => e.delta).join(', ') + ' (scores ' + fb.map((x) => x.o).join(', ') + ')');

  const myFb = fb.find((x) => x.user_id === alice.id)!;
  const myElo = expected.find((e) => e.userId === alice.id)!;
  const repApi = await api('GET', '/api/rooms/' + r1 + '/report', alice.token);
  check('report API: completed, AI notice, your numbers match the database', repApi.body?.status === 'completed' && repApi.body?.aiGenerated === true && repApi.body?.you?.overallScore === myFb.o && repApi.body?.you?.eloDelta === myElo.delta && repApi.body?.participants?.length === 3, JSON.stringify([repApi.body?.status, repApi.body?.you?.overallScore, myFb.o]));
  const dbMine = (await pool.query('SELECT COUNT(*)::int AS n FROM room_mcqs WHERE room_id = $1 AND (user_id IS NULL OR user_id = $2)', [r1, alice.id])).rows[0].n;
  const bobPersonal = new Set((await pool.query('SELECT id FROM room_mcqs WHERE room_id = $1 AND user_id = $2', [r1, bob.id])).rows.map((x) => x.id));
  const mcqApi = await api('GET', '/api/rooms/' + r1 + '/mcqs', alice.token);
  check('questions API: shared ones plus only your own personal ones', mcqApi.body?.mcqs?.length === dbMine && mcqApi.body.mcqs.every((m: any) => !bobPersonal.has(m.id)), String(mcqApi.body?.mcqs?.length) + ' vs ' + dbMine);
  const notesApi = await api('GET', '/api/me/revision-notes', alice.token);
  check('revision notes API lists this call and your learner profile', notesApi.body?.notes?.some((n: any) => n.roomId === r1) === true && notesApi.body?.progress !== null);
  check('a stranger gets 404 for the report', (await api('GET', '/api/rooms/' + r1 + '/report', dave.token)).status === 404);
  const afterRated = await Promise.all(crew.map((id) => userRow(id)));

  // ---------- 2 ----------
  section('2. Repeated requests do not repeat the work');
  await api('POST', '/api/rooms/' + r1 + '/leave', alice.token);
  await api('POST', '/api/rooms/' + r1 + '/end', bob.token, { reason: 'COMPLETED' });
  await sleep(3000);
  check('follow-up /leave and /end: still one outbox row', (await outboxRows(r1)).length === 1);
  check('...and still the same number of Kafka messages', msgsFor(col.seen, r1).length === k1.length, String(msgsFor(col.seen, r1).length));

  // ---------- 3 ----------
  section('3. Duplicate Kafka deliveries do nothing');
  const before = await stateSnapshot(r1, crew);
  const dup = JSON.stringify({ eventId: ob1.id, roomId: r1, transcriptR2Key: st1.transcript_r2_key, attempt: 1 });
  const producer = await getProducer();
  for (let i = 0; i < 3; i++) await producer.send({ topic: env.kafka.topicFinalized, messages: [{ key: r1, value: dup }] });
  await sleep(8000);
  const afterDup = await stateSnapshot(r1, crew);
  check('after 3 duplicate messages nothing changed (job, ratings, memory, every saved row)', before === afterDup, afterDup);

  // ---------- 4 ----------
  section('4. The same discussion as a casual call');
  console.log('      (another 20 to 90 seconds)');
  const r4 = await finishCall(alice, [bob, carol], false, segs);
  const w4 = await waitAi(r4, 240);
  const st4 = await roomState(r4);
  check('the casual call completes', w4.ok && st4.ai_status === 'COMPLETED', JSON.stringify(st4));
  if (st4.ai_status === 'COMPLETED') {
    check('feedback, notes and questions are saved', (await count('user_room_feedback', r4)) === 3 && (await count('user_revision_notes', r4)) === 3 && (await count('room_mcqs', r4)) >= 1);
    const now4 = await Promise.all(crew.map((id) => userRow(id)));
    check('no rating and no rated-call count changed', now4.every((u, i) => u.elo_rating === afterRated[i].elo_rating && u.total_rated_calls === 1));
    const parts4 = await Promise.all(crew.map((id) => partRow(r4, id)));
    check('elo_after equals elo_before for everyone', parts4.every((x) => x.elo_after === x.elo_before));
    const rep4 = await api('GET', '/api/rooms/' + r4 + '/report', alice.token);
    check('report API: ELO not applied, change 0', rep4.body?.eloApplied === false && rep4.body?.you?.eloDelta === 0);
    check('the learner memory moved on to the newer call', (await pool.query('SELECT COUNT(*)::int AS n FROM user_ai_memory WHERE last_room_id = $1', [r4])).rows[0].n === 3);
  }

  // ---------- 5 ----------
  section('5. A call with almost no speech');
  const r5 = await finishCall(alice, [bob], true, short);
  const w5 = await waitAi(r5, 90);
  const rep5 = await api('GET', '/api/rooms/' + r5 + '/report', alice.token);
  check('completed as "not enough speech", no personal feedback, no questions', w5.ok && rep5.body?.status === 'insufficient_speech' && rep5.body?.you === null && rep5.body?.mcqs?.length === 0, JSON.stringify(rep5.body?.status));
  const now5 = await Promise.all(crew.map((id) => userRow(id)));
  check('ratings did not move', now5.every((u, i) => u.elo_rating === afterRated[i].elo_rating && u.total_rated_calls === 1));

  // ---------- 6 ----------
  section('6. Kafka goes down while a call ends');
  console.log('      (stops Kafka for a moment, this part takes 1 to 3 minutes)');
  execSync('docker stop voxora_kafka', { stdio: 'ignore' });
  let r6 = '';
  try {
    r6 = await finishCall(alice, [bob], true, short);
    await sleep(4000);
    const rows = await outboxRows(r6);
    check('the call still completes and the job waits in the outbox (PENDING)', rows.length === 1 && rows[0].status === 'PENDING', JSON.stringify(rows.map((x) => x.status)));
    check('rooms.ai_status is PENDING (not lost, not failed)', (await roomState(r6)).ai_status === 'PENDING');
  } finally {
    execSync('docker start voxora_kafka', { stdio: 'ignore' });
  }
  console.log('      (Kafka restarted, waiting for the relay and the worker to catch up...)');
  const w6 = await waitAi(r6, 240);
  check('after Kafka is back, the job completes by itself', w6.ok && (await roomState(r6)).ai_status === 'COMPLETED', w6.seconds + ' s');
  check('exactly one report exists for it', (await count('room_ai_reports', r6)) === 1);

  const finalUsers = await Promise.all(crew.map((id) => userRow(id)));
  check('after everything, ratings changed only because of the one rated call with speech', finalUsers.every((u, i) => u.elo_rating === afterRated[i].elo_rating && u.total_rated_calls === 1));
}

async function runBroken() {
  const alice = await login('alice@voxora.test');
  const bob = await login('bob@voxora.test');
  const carol = await login('carol@voxora.test');
  const crew = [alice.id, bob.id, carol.id];
  const segs = realSegments({ alice: alice.id, bob: bob.id, carol: carol.id });
  await pool.query('UPDATE users SET elo_rating = 1200, total_rated_calls = 0 WHERE id = ANY($1::uuid[])', [crew]);
  await pool.query('DELETE FROM user_ai_memory WHERE user_id = ANY($1::uuid[])', [crew]);
  const dlq = await startCollector(env.kafka.topicDlq);
  collectors.push(dlq);
  await sleep(3000);

  section('Both AI providers are broken (the worker was started with invalid keys)');
  const rb = await finishCall(alice, [bob, carol], true, segs);
  const dead = await waitFor(async () => (await outboxRows(rb))[0]?.status === 'DEAD', 120);
  const ob = (await outboxRows(rb))[0];
  check('the job ends DEAD (is the worker running with the invalid keys?)', dead.ok, JSON.stringify(ob));
  check('a bad key is a permanent error, so there were no retries (1 attempt)', ob?.attempts === 1, String(ob?.attempts));
  const st = await roomState(rb);
  check('rooms.ai_status FAILED with a short ai_error_message', st.ai_status === 'FAILED' && String(st.ai_error_message).includes('AI providers failed') && String(st.ai_error_message).length <= 300, String(st.ai_error_message));
  check('the error message does not leak any key', !String(st.ai_error_message).includes('bad-key'));
  check('nothing partial was saved (no report, feedback, notes, questions)', (await count('room_ai_reports', rb)) === 0 && (await count('user_room_feedback', rb)) === 0 && (await count('user_revision_notes', rb)) === 0 && (await count('room_mcqs', rb)) === 0);
  const users = await Promise.all(crew.map((id) => userRow(id)));
  check('ratings did not move', users.every((u) => u.elo_rating === 1200 && u.total_rated_calls === 0));
  const parts = await Promise.all(crew.map((id) => partRow(rb, id)));
  check('elo_after equals elo_before', parts.every((x) => x.elo_after === x.elo_before));
  const gotDlq = await waitFor(async () => msgsFor(dlq.seen, rb).length >= 1, 30);
  check('a message for the room is in the dead-letter topic', gotDlq.ok);
  const dm = msgsFor(dlq.seen, rb)[0]?.value;
  check('...with the room, the number of attempts and the error', dm?.roomId === rb && dm?.attempts === 1 && String(dm?.error).includes('AI providers failed'), JSON.stringify(dm));
  const rep = await api('GET', '/api/rooms/' + rb + '/report', alice.token);
  check('report API: status failed, with the short error', rep.body?.status === 'failed' && String(rep.body?.error).includes('AI providers failed'));
  const mc = await api('GET', '/api/rooms/' + rb + '/mcqs', alice.token);
  check('questions API: status failed and no questions', mc.body?.status === 'failed' && mc.body?.mcqs?.length === 0);
}

async function main() {
  const snap = await pool.query("SELECT id, elo_rating, total_rated_calls FROM users WHERE email LIKE '%@voxora.test'");
  console.log('Mode: ' + (BROKEN ? 'BROKEN providers' : 'normal'));
  try {
    const health = await api('GET', '/health', null);
    if (health.status !== 200) throw new Error('The API is not running on port 4000');
    if (BROKEN) await runBroken();
    else await runNormal();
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
      const ids = snap.rows.map((r) => r.id);
      await pool.query('DELETE FROM user_ai_memory WHERE user_id = ANY($1::uuid[])', [ids]);
      if (createdRooms.length) await pool.query('DELETE FROM rooms WHERE id = ANY($1::uuid[])', [createdRooms]);
      for (const row of snap.rows) {
        await pool.query('UPDATE users SET elo_rating = $2, total_rated_calls = $3 WHERE id = $1', [row.id, row.elo_rating, row.total_rated_calls]);
      }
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
