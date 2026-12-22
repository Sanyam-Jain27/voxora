export {};
import './safety';
import { randomUUID } from 'crypto';
import { pool } from '../../db/pool';
import { persistAnalysis } from '../../services/ai/persist';
import { AnalyzeOutcome, PipelineResult } from '../../services/ai/pipeline';

const BASE = 'http://localhost:' + (process.env.PORT || 4000);
let passed = 0;
let failed = 0;
const createdRooms: string[] = [];

type Player = { id: string; name: string; elo: number; score: number };

function check(name: string, ok: boolean, detail = '') {
  if (ok) {
    passed++;
    console.log('PASS  ' + name);
  } else {
    failed++;
    console.log('FAIL  ' + name + (detail ? '  -> ' + detail : ''));
  }
}
const section = (t: string) => console.log('\n== ' + t + ' ==');

async function api(method: string, path: string, token: string | null) {
  const res = await fetch(BASE + path, { method, headers: token ? { Authorization: 'Bearer ' + token } : {} });
  let json: any = null;
  try {
    json = await res.json();
  } catch {}
  return { status: res.status, body: json, headers: res.headers };
}

async function login(email: string) {
  const res = await fetch(BASE + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'Test@1234' }),
  });
  const j: any = await res.json();
  return { token: j.token as string, id: j.user.id as string };
}

type RoomOpts = {
  mode?: string;
  rated?: boolean;
  callStatus?: string;
  aiStatus?: string;
  aiError?: string | null;
  outbox?: 'PROCESSING' | 'QUEUED' | null;
  players: Player[];
};

async function makeRoom(o: RoomOpts): Promise<string> {
  const roomId = randomUUID();
  const mode = o.mode ?? 'ONE_ON_ONE';
  const callStatus = o.callStatus ?? 'COMPLETED';
  for (const pl of o.players) await pool.query('UPDATE users SET elo_rating = $2, total_rated_calls = 0 WHERE id = $1', [pl.id, pl.elo]);
  await pool.query(
    'INSERT INTO rooms (id, mode, max_participants, duration_minutes, is_rated, topic, call_status, ended_at, transcript_r2_key, ai_status, ai_error_message) ' +
      "VALUES ($1, $2, $3, 10, $4, 'Soft skills matter more than technical skills', $5, " +
      "CASE WHEN $5 = 'COMPLETED' OR $5 = 'ENDED' THEN NOW() END, 'transcripts/x/transcript.json', $6, $7)",
    [roomId, mode, mode === 'ONE_ON_ONE' ? 2 : 4, o.rated ?? false, callStatus, o.aiStatus ?? 'PENDING', o.aiError ?? null]
  );
  for (const pl of o.players) {
    await pool.query('INSERT INTO room_participants (room_id, user_id, elo_before, elo_after) VALUES ($1, $2, $3, $3)', [roomId, pl.id, pl.elo]);
  }
  const ob = o.outbox === undefined ? 'PROCESSING' : o.outbox;
  if (ob === 'PROCESSING') {
    await pool.query("INSERT INTO ai_outbox (room_id, transcript_r2_key, status, attempts, locked_at) VALUES ($1, 'k', 'PROCESSING', 1, NOW())", [roomId]);
  } else if (ob === 'QUEUED') {
    await pool.query("INSERT INTO ai_outbox (room_id, transcript_r2_key, status, next_run_at) VALUES ($1, 'k', 'PENDING', NOW() + INTERVAL '1 day')", [roomId]);
  }
  createdRooms.push(roomId);
  return roomId;
}

function makeResult(players: Player[]): AnalyzeOutcome {
  const mcq = (userId: string | null, i: number) => ({
    userId,
    question: 'Question ' + i + ' about the discussion?',
    options: ['a', 'b', 'c', 'd'],
    correctIndex: i % 4,
    explanation: 'Because of segment ' + i,
    groundedSegmentIndex: i,
  });
  const result: PipelineResult = {
    roomSummary: 'Summary of the call.',
    overallFeedback: 'Overall feedback for the call.',
    users: players.map((pl) => ({
      userId: pl.id,
      communicationScore: pl.score,
      domainScore: pl.score,
      overallScore: pl.score,
      participationWeight: 1 / players.length,
      strengths: ['clear for ' + pl.name],
      improvements: ['pace for ' + pl.name],
      groundedQuotes: [{ segmentIndex: 0, quote: 'q', note: 'n' }],
      revisionNote: { title: 'Revision for ' + pl.name, markdown: '## Notes for ' + pl.name + '\n' + 'x'.repeat(250), keyTakeaways: ['a', 'b', 'c'] },
      updatedMemory: { recurringWeaknesses: ['w1'], improvedAreas: ['i1'], masteredTopics: [], recentFocus: ['focus'] },
    })),
    mcqs: [...[0, 1, 2, 3, 4].map((i) => mcq(null, i)), ...players.flatMap((pl, k) => [mcq(pl.id, 10 + k), mcq(pl.id, 20 + k)])],
    criticRetries: 0,
    remainingIssues: [],
    removedMcqs: 0,
    criticSkipped: false,
    usage: [{ agent: 'synth', provider: 'gemini', model: 'gemini-3.5-flash-lite', startedAt: 0, endedAt: 1 }],
    raw: {} as PipelineResult['raw'],
  };
  return { kind: 'analyzed', result };
}

async function main() {
  const alice = await login('alice@voxora.test');
  const bob = await login('bob@voxora.test');
  const carol = await login('carol@voxora.test');
  const ids = [alice.id, bob.id, carol.id];
  const snap = await pool.query("SELECT id, elo_rating, total_rated_calls FROM users WHERE email LIKE '%@voxora.test'");
  await pool.query('DELETE FROM user_revision_notes WHERE user_id = ANY($1::uuid[])', [ids]);
  await pool.query('DELETE FROM user_ai_memory WHERE user_id = ANY($1::uuid[])', [ids]);

  const A: Player = { id: alice.id, name: 'Alice', elo: 1200, score: 80 };
  const B: Player = { id: bob.id, name: 'Bob', elo: 1200, score: 60 };

  try {
    section('1. Login is required');
    const anyRoom = randomUUID();
    for (const path of ['/api/rooms/' + anyRoom + '/report', '/api/rooms/' + anyRoom + '/mcqs', '/api/me/revision-notes']) {
      check('no token -> 401 for ' + path.replace(anyRoom, ':id'), (await api('GET', path, null)).status === 401);
    }

    section('2. The report of a finished rated call');
    const rated = await makeRoom({ rated: true, players: [A, B] });
    await persistAnalysis(rated, makeResult([A, B]));
    let r = await api('GET', '/api/rooms/' + rated + '/report', alice.token);
    check('a participant gets the report (200, status completed)', r.status === 200 && r.body?.status === 'completed', JSON.stringify([r.status, r.body?.status]));
    check('rate-limit headers are present', r.headers.get('x-ratelimit-limit') === '60');
    check('it says it is AI-generated and shows the notice', r.body?.aiGenerated === true && String(r.body?.notice).includes('AI'));
    check('room details are included', r.body?.room?.mode === 'ONE_ON_ONE' && r.body?.room?.isRated === true && r.body?.room?.durationMinutes === 10);
    check('summary and overall feedback are included', r.body?.report?.summary === 'Summary of the call.' && !!r.body?.report?.overallFeedback);
    check('your scores, strengths and ELO change are included (Alice: 80, +10)', r.body?.you?.overallScore === 80 && r.body?.you?.eloDelta === 10 && r.body?.you?.eloAfter === 1210 && r.body?.you?.strengths?.[0] === 'clear for Alice', JSON.stringify(r.body?.you));
    check('the scoreboard shows both people with scores and ELO changes', r.body?.participants?.length === 2 && r.body.participants.find((p: any) => p.displayName === 'Bob')?.eloDelta === -10);
    check("the scoreboard does not show the other person's detailed feedback", r.body?.participants?.every((p: any) => p.strengths === undefined));
    check('your questions: 5 shared + 2 personal = 7, none of Bob\'s', r.body?.mcqs?.length === 7 && r.body.mcqs.filter((m: any) => m.scope === 'personal').length === 2);
    check('eloApplied is true for a rated, analysed call', r.body?.eloApplied === true);
    const bobView = await api('GET', '/api/rooms/' + rated + '/report', bob.token);
    check("Bob sees his own scores (60, -10), not Alice's", bobView.body?.you?.overallScore === 60 && bobView.body?.you?.eloDelta === -10);

    section('3. Strangers and bad input');
    r = await api('GET', '/api/rooms/' + rated + '/report', carol.token);
    check('someone who was not in the room -> 404', r.status === 404, String(r.status));
    r = await api('GET', '/api/rooms/' + rated + '/mcqs', carol.token);
    check('...also for the questions -> 404', r.status === 404, String(r.status));
    r = await api('GET', '/api/rooms/' + randomUUID() + '/report', alice.token);
    check('an unknown room -> 404', r.status === 404, String(r.status));
    r = await api('GET', '/api/rooms/not-a-uuid/report', alice.token);
    check('a bad id -> 400', r.status === 400, String(r.status));

    section('4. The questions');
    r = await api('GET', '/api/rooms/' + rated + '/mcqs', alice.token);
    check('questions come with answers by default', r.status === 200 && r.body?.mcqs?.length === 7 && r.body.mcqs.every((m: any) => typeof m.correctIndex === 'number' && !!m.explanation));
    check('shared questions come first, then personal ones', r.body?.mcqs?.slice(0, 5).every((m: any) => m.scope === 'shared') && r.body?.mcqs?.slice(5).every((m: any) => m.scope === 'personal'));
    r = await api('GET', '/api/rooms/' + rated + '/mcqs?answers=false', alice.token);
    check('?answers=false hides the correct answers and explanations', r.body?.mcqs?.length === 7 && r.body.mcqs.every((m: any) => m.correctIndex === undefined && m.explanation === undefined));
    r = await api('GET', '/api/rooms/' + rated + '/mcqs?answers=maybe', alice.token);
    check('a bad ?answers value -> 400', r.status === 400, String(r.status));

    section('5. The different states of a call');
    const casual = await makeRoom({ rated: false, players: [A, B] });
    await persistAnalysis(casual, makeResult([A, B]));
    r = await api('GET', '/api/rooms/' + casual + '/report', alice.token);
    check('a casual call: completed, ELO not applied, change 0', r.body?.status === 'completed' && r.body?.eloApplied === false && r.body?.you?.eloDelta === 0, JSON.stringify(r.body?.you?.eloDelta));

    const quiet = await makeRoom({ rated: true, players: [A, B] });
    await persistAnalysis(quiet, { kind: 'insufficient', reason: 'only 4 sentences were spoken (at least 6 are needed)' });
    r = await api('GET', '/api/rooms/' + quiet + '/report', alice.token);
    check('not enough speech: its own status, no personal feedback, no questions', r.body?.status === 'insufficient_speech' && r.body?.you === null && r.body?.mcqs?.length === 0 && r.body?.eloApplied === false);
    check('...and the reason is shown', String(r.body?.report?.summary).includes('Not enough speech'));

    const queued = await makeRoom({ rated: true, outbox: 'QUEUED', players: [A, B] });
    r = await api('GET', '/api/rooms/' + queued + '/report', alice.token);
    check('waiting for the AI -> status pending', r.status === 200 && r.body?.status === 'pending' && r.body?.you === undefined, JSON.stringify(r.body?.status));

    const busy = await makeRoom({ rated: true, outbox: 'PROCESSING', players: [A, B] });
    r = await api('GET', '/api/rooms/' + busy + '/report', alice.token);
    check('a worker is busy with it -> status processing', r.body?.status === 'processing');
    r = await api('GET', '/api/rooms/' + busy + '/mcqs', alice.token);
    check('questions are empty until the analysis is ready', r.body?.status === 'processing' && r.body?.mcqs?.length === 0);

    const broken = await makeRoom({ rated: true, aiStatus: 'FAILED', aiError: 'AI providers failed: gemini: HTTP 503', players: [A, B] });
    r = await api('GET', '/api/rooms/' + broken + '/report', alice.token);
    check('failed analysis -> status failed with the short error', r.body?.status === 'failed' && String(r.body?.error).includes('503'));

    const live = await makeRoom({ callStatus: 'ACTIVE', outbox: null, players: [A, B] });
    r = await api('GET', '/api/rooms/' + live + '/report', alice.token);
    check('a call still running -> call_in_progress', r.body?.status === 'call_in_progress');

    const cancelled = await makeRoom({ callStatus: 'ENDED', outbox: null, players: [A, B] });
    r = await api('GET', '/api/rooms/' + cancelled + '/report', alice.token);
    check('a cancelled room -> no_analysis', r.body?.status === 'no_analysis');

    section('6. Revision notes and paging');
    await pool.query('DELETE FROM user_revision_notes WHERE user_id = ANY($1::uuid[])', [ids]);
    const nrooms: string[] = [];
    for (let i = 0; i < 3; i++) {
      const rm = await makeRoom({ rated: false, players: [A, B] });
      await persistAnalysis(rm, makeResult([A, B]));
      nrooms.push(rm);
    }
    // Two notes with exactly the same time (tests ties) and one older.
    await pool.query("UPDATE user_revision_notes SET created_at = '2026-12-01 10:00:00.123456+00' WHERE room_id = ANY($1::uuid[])", [[nrooms[0], nrooms[1]]]);
    await pool.query("UPDATE user_revision_notes SET created_at = '2026-11-30 09:00:00+00' WHERE room_id = $1", [nrooms[2]]);

    r = await api('GET', '/api/me/revision-notes', alice.token);
    check('Alice gets her notes (3) newest first, with the AI notice', r.status === 200 && r.body?.notes?.length === 3 && r.body?.notice?.includes('AI') && r.body.notes[2].roomId === nrooms[2], JSON.stringify(r.body?.notes?.length));
    check('each note has title, markdown, takeaways, room and score', r.body?.notes?.every((n: any) => n.title && n.markdown && n.keyTakeaways?.length === 3 && n.room?.mode && n.overallScore === 80));
    check('only her own notes (the title mentions Alice)', r.body?.notes?.every((n: any) => String(n.title).includes('Alice')));
    check('her learner profile is included', Array.isArray(r.body?.progress?.recurringWeaknesses) && r.body?.progress?.recurringWeaknesses?.[0] === 'w1' && r.body?.nextCursor === null);

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const url: string = '/api/me/revision-notes?limit=1' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
      const page: any = await api('GET', url, alice.token);
      for (const n of page.body?.notes ?? []) seen.push(n.roomId);
      cursor = page.body?.nextCursor ?? null;
      pages++;
    } while (cursor && pages < 10);
    check('paging with limit=1 takes 3 pages', pages === 3, String(pages));
    check('...and every note appears exactly once (even two with the same time)', seen.length === 3 && new Set(seen).size === 3 && seen[2] === nrooms[2], JSON.stringify(seen));

    r = await api('GET', '/api/me/revision-notes', bob.token);
    check('Bob sees only his own notes', r.body?.notes?.length === 3 && r.body.notes.every((n: any) => String(n.title).includes('Bob')));
    r = await api('GET', '/api/me/revision-notes', carol.token);
    check('Carol (no calls) gets an empty list and no profile', r.status === 200 && r.body?.notes?.length === 0 && r.body?.progress === null);
    check('a bad cursor -> 400', (await api('GET', '/api/me/revision-notes?cursor=garbage', alice.token)).status === 400);
    check('limit 0 -> 400', (await api('GET', '/api/me/revision-notes?limit=0', alice.token)).status === 400);
    check('limit 100 -> 400', (await api('GET', '/api/me/revision-notes?limit=100', alice.token)).status === 400);
  } catch (err) {
    failed++;
    console.error('Test crashed:', err);
  } finally {
    await pool.query('DELETE FROM user_ai_memory WHERE user_id = ANY($1::uuid[])', [ids]);
    if (createdRooms.length) await pool.query('DELETE FROM rooms WHERE id = ANY($1::uuid[])', [createdRooms]);
    for (const row of snap.rows) {
      await pool.query('UPDATE users SET elo_rating = $2, total_rated_calls = $3 WHERE id = $1', [row.id, row.elo_rating, row.total_rated_calls]);
    }
    await pool.end();
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('Check crashed:', err);
  process.exit(1);
});
