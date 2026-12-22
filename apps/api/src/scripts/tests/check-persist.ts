export {};
import './safety';
import { randomUUID } from 'crypto';
import { pool } from '../../db/pool';
import { computeElo } from '../../services/ai/elo';
import { persistAnalysis } from '../../services/ai/persist';
import { AnalyzeOutcome, PipelineResult } from '../../services/ai/pipeline';

let passed = 0;
let failed = 0;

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

const deltas = (players: { userId: string; rating: number; score: number }[]) => computeElo(players).map((c) => c.delta);
const p = (userId: string, rating: number, score: number) => ({ userId, rating, score });

async function main() {
  section('1. The ELO maths (no database)');
  check('equal ratings, 80 vs 60 (20 apart): winner +10, loser -10', deltas([p('a', 1200, 80), p('b', 1200, 60)]).join() === '10,-10', deltas([p('a', 1200, 80), p('b', 1200, 60)]).join());
  check('equal scores: nobody moves', deltas([p('a', 1200, 70), p('b', 1200, 70)]).join() === '0,0');
  check('a 3-point lead (noise level) moves ratings by only 2', deltas([p('a', 1200, 73), p('b', 1200, 70)]).join() === '2,-2', deltas([p('a', 1200, 73), p('b', 1200, 70)]).join());
  check('a 4-point lead moves ratings by only 3 (it used to be 12)', deltas([p('a', 1200, 74), p('b', 1200, 70)]).join() === '3,-3', deltas([p('a', 1200, 74), p('b', 1200, 70)]).join());
  const ladder = [2, 5, 10, 20, 40].map((lead) => deltas([p('a', 1200, 50 + lead), p('b', 1200, 50)])[0]);
  check('a bigger lead always moves ratings more (1, 3, 6, 10, 12)', ladder.join() === '1,3,6,10,12', ladder.join());
  check('the favourite (1400) wins by 20: only +4', deltas([p('a', 1400, 80), p('b', 1200, 60)]).join() === '4,-4', deltas([p('a', 1400, 80), p('b', 1200, 60)]).join());
  check('an upset (1200 beats 1400 by 20): +16 and -16', deltas([p('a', 1200, 80), p('b', 1400, 60)]).join() === '16,-16', deltas([p('a', 1200, 80), p('b', 1400, 60)]).join());
  check('the favourite is 1 point behind: -7 and +7', deltas([p('a', 1400, 70), p('b', 1200, 71)]).join() === '-7,7', deltas([p('a', 1400, 70), p('b', 1200, 71)]).join());
  const three = deltas([p('a', 1200, 90), p('b', 1200, 70), p('c', 1200, 50)]);
  check('3 players, equal ratings, scores 90/70/50: +11, 0, -11', three.join() === '11,0,-11', three.join());
  check('the changes of one call add up to zero (equal ratings)', three.reduce((x, y) => x + y, 0) === 0);
  const floor = computeElo([p('a', 105, 40), p('b', 105, 80)]);
  check('ratings never go below 100', floor[0].after === 100 && floor[0].delta === -5 && floor[1].after === 117, JSON.stringify(floor));
  check('a single player never changes', deltas([p('a', 1200, 80)]).join() === '0');
  check('no "-0" values', computeElo([p('a', 1200, 70), p('b', 1200, 70)]).every((c) => !Object.is(c.delta, -0)));

  // ---------- database tests ----------
  const users = await pool.query("SELECT id, email FROM users WHERE email IN ('alice@voxora.test','bob@voxora.test','carol@voxora.test')");
  const id = (name: string): string => users.rows.find((r) => r.email === name + '@voxora.test').id;
  const ALICE = id('alice');
  const BOB = id('bob');
  const CAROL = id('carol');
  const snap = await pool.query("SELECT id, elo_rating, total_rated_calls FROM users WHERE email LIKE '%@voxora.test'");
  const createdRooms: string[] = [];

  type Player = { id: string; name: string; elo: number; score: number };

  // A finished room, with a job that a worker has already claimed (status PROCESSING).
  async function makeRoom(rated: boolean, mode: string, players: Player[], outboxStatus = 'PROCESSING'): Promise<string> {
    const roomId = randomUUID();
    for (const pl of players) await pool.query('UPDATE users SET elo_rating = $2, total_rated_calls = 0 WHERE id = $1', [pl.id, pl.elo]);
    await pool.query(
      "INSERT INTO rooms (id, mode, max_participants, duration_minutes, is_rated, call_status, transcript_r2_key, ai_status) " +
        "VALUES ($1, $2, $3, 10, $4, 'COMPLETED', $5, 'PENDING')",
      [roomId, mode, mode === 'ONE_ON_ONE' ? 2 : 4, rated, 'transcripts/' + roomId + '/transcript.json']
    );
    for (const pl of players) {
      await pool.query('INSERT INTO room_participants (room_id, user_id, elo_before, elo_after) VALUES ($1, $2, $3, $3)', [roomId, pl.id, pl.elo]);
    }
    if (outboxStatus !== 'NONE') {
      await pool.query(
        'INSERT INTO ai_outbox (room_id, transcript_r2_key, status, attempts) VALUES ($1, $2, $3, 1)',
        [roomId, 'transcripts/' + roomId + '/transcript.json', outboxStatus]
      );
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
        strengths: ['clear'],
        improvements: ['pace'],
        groundedQuotes: [{ segmentIndex: 0, quote: 'q', note: 'n' }],
        revisionNote: { title: 'Revision for ' + pl.name, markdown: '## Notes\n' + 'x'.repeat(250), keyTakeaways: ['a', 'b', 'c'] },
        updatedMemory: { recurringWeaknesses: ['w1'], improvedAreas: [], masteredTopics: [], recentFocus: ['focus'] },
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

  const userRow = async (uid: string) => (await pool.query('SELECT elo_rating, total_rated_calls FROM users WHERE id = $1', [uid])).rows[0];
  const partRow = async (roomId: string, uid: string) =>
    (await pool.query('SELECT elo_before, elo_after FROM room_participants WHERE room_id = $1 AND user_id = $2', [roomId, uid])).rows[0];
  const count = async (table: string, roomId: string) =>
    (await pool.query('SELECT COUNT(*)::int AS n FROM ' + table + ' WHERE room_id = $1', [roomId])).rows[0].n as number;
  const roomState = async (roomId: string) =>
    (await pool.query('SELECT r.ai_status, r.ai_error_message, o.status AS outbox FROM rooms r JOIN ai_outbox o ON o.room_id = r.id WHERE r.id = $1', [roomId])).rows[0];

  try {
    section('2. A rated 1-on-1 call is saved and settled');
    const a1: Player = { id: ALICE, name: 'Alice', elo: 1200, score: 80 };
    const b1: Player = { id: BOB, name: 'Bob', elo: 1200, score: 60 };
    const room1 = await makeRoom(true, 'ONE_ON_ONE', [a1, b1]);
    const out1 = makeResult([a1, b1]);
    const save1 = await persistAnalysis(room1, out1);
    check('the save is applied', save1.applied === true, String(save1.skippedReason));
    check('ELO: Alice 1210, Bob 1190 (users table)', (await userRow(ALICE)).elo_rating === 1210 && (await userRow(BOB)).elo_rating === 1190);
    check('total_rated_calls went up by 1 for both', (await userRow(ALICE)).total_rated_calls === 1 && (await userRow(BOB)).total_rated_calls === 1);
    const pa = await partRow(room1, ALICE);
    const pb = await partRow(room1, BOB);
    check('room_participants: elo_before kept, elo_after = elo_before + change', pa.elo_before === 1200 && pa.elo_after === 1210 && pb.elo_before === 1200 && pb.elo_after === 1190);
    check('feedback and notes saved for both people', (await count('user_room_feedback', room1)) === 2 && (await count('user_revision_notes', room1)) === 2);
    check('9 questions saved (5 shared + 2 each)', (await count('room_mcqs', room1)) === 9);
    const rep = (await pool.query('SELECT provider, model, prompt_version, insufficient_speech, critic_retries, raw_output_json IS NOT NULL AS has_raw FROM room_ai_reports WHERE room_id = $1', [room1])).rows[0];
    check('the report records the provider, model and prompt version', rep?.provider === 'gemini' && rep?.model === 'gemini-3.5-flash-lite' && rep?.prompt_version === 'v1' && rep?.insufficient_speech === false && rep?.has_raw === true, JSON.stringify(rep));
    const mem = await pool.query('SELECT COUNT(*)::int AS n FROM user_ai_memory WHERE last_room_id = $1', [room1]);
    check('the learner memory was saved for both people', mem.rows[0].n === 2);
    const st1 = await roomState(room1);
    check('rooms.ai_status COMPLETED with no error, outbox COMPLETED', st1.ai_status === 'COMPLETED' && st1.ai_error_message === null && st1.outbox === 'COMPLETED', JSON.stringify(st1));

    section('3. Doing it again changes nothing');
    const again = await persistAnalysis(room1, out1);
    check('a second save is skipped', again.applied === false, String(again.skippedReason));
    check('ELO was not applied twice', (await userRow(ALICE)).elo_rating === 1210 && (await userRow(BOB)).elo_rating === 1190 && (await userRow(ALICE)).total_rated_calls === 1);
    check('no extra rows were created', (await count('user_room_feedback', room1)) === 2 && (await count('room_mcqs', room1)) === 9 && (await count('room_ai_reports', room1)) === 1);

    const a2: Player = { id: ALICE, name: 'Alice', elo: 1200, score: 80 };
    const b2: Player = { id: BOB, name: 'Bob', elo: 1200, score: 60 };
    const room2 = await makeRoom(true, 'ONE_ON_ONE', [a2, b2]);
    const out2 = makeResult([a2, b2]);
    const many = await Promise.all(Array.from({ length: 5 }, () => persistAnalysis(room2, out2)));
    check('5 saves at the same moment: exactly 1 applies', many.filter((m) => m.applied).length === 1, JSON.stringify(many.map((m) => m.applied)));
    check('ELO was applied once (1210 and 1190)', (await userRow(ALICE)).elo_rating === 1210 && (await userRow(BOB)).elo_rating === 1190);

    section('4. Rooms that must not change ELO');
    const a3: Player = { id: ALICE, name: 'Alice', elo: 1250, score: 90 };
    const b3: Player = { id: BOB, name: 'Bob', elo: 1150, score: 40 };
    const room3 = await makeRoom(false, 'ONE_ON_ONE', [a3, b3]);
    const save3 = await persistAnalysis(room3, makeResult([a3, b3]));
    check('a casual room is saved', save3.applied === true && (await count('user_room_feedback', room3)) === 2);
    check('...but no rating or rated-call count changed', (await userRow(ALICE)).elo_rating === 1250 && (await userRow(BOB)).elo_rating === 1150 && (await userRow(ALICE)).total_rated_calls === 0);
    const p3 = await partRow(room3, ALICE);
    check('...and elo_after stays equal to elo_before', p3.elo_after === p3.elo_before);

    const a4: Player = { id: ALICE, name: 'Alice', elo: 1200, score: 0 };
    const b4: Player = { id: BOB, name: 'Bob', elo: 1200, score: 0 };
    const room4 = await makeRoom(true, 'ONE_ON_ONE', [a4, b4]);
    const save4 = await persistAnalysis(room4, { kind: 'insufficient', reason: 'only 4 sentences were spoken (at least 6 are needed)' });
    const rep4 = (await pool.query('SELECT insufficient_speech, summary, provider FROM room_ai_reports WHERE room_id = $1', [room4])).rows[0];
    check('a rated call with not enough speech is saved as such', save4.applied === true && rep4?.insufficient_speech === true && String(rep4?.summary).includes('Not enough speech'), JSON.stringify(rep4));
    check('...with no feedback rows and no ELO change', (await count('user_room_feedback', room4)) === 0 && (await userRow(ALICE)).elo_rating === 1200 && (await userRow(ALICE)).total_rated_calls === 0);
    check('...and the job is COMPLETED', (await roomState(room4)).ai_status === 'COMPLETED');

    section('5. More players, and the rating floor');
    const g = [
      { id: ALICE, name: 'Alice', elo: 1200, score: 90 },
      { id: BOB, name: 'Bob', elo: 1200, score: 70 },
      { id: CAROL, name: 'Carol', elo: 1200, score: 50 },
    ];
    const room5 = await makeRoom(true, 'GD', g);
    await persistAnalysis(room5, makeResult(g));
    const r5 = [(await userRow(ALICE)).elo_rating, (await userRow(BOB)).elo_rating, (await userRow(CAROL)).elo_rating];
    check('3-player GD: 1211, 1200, 1189', r5.join() === '1211,1200,1189', r5.join());

    const f = [
      { id: ALICE, name: 'Alice', elo: 105, score: 40 },
      { id: BOB, name: 'Bob', elo: 105, score: 80 },
    ];
    const room6 = await makeRoom(true, 'ONE_ON_ONE', f);
    await persistAnalysis(room6, makeResult(f));
    check('the loser stops at the floor of 100 (and the record says 100)', (await userRow(ALICE)).elo_rating === 100 && (await partRow(room6, ALICE)).elo_after === 100);

    section('6. A failure in the middle saves nothing');
    const a7: Player = { id: ALICE, name: 'Alice', elo: 1200, score: 80 };
    const b7: Player = { id: BOB, name: 'Bob', elo: 1200, score: 60 };
    const room7 = await makeRoom(true, 'ONE_ON_ONE', [a7, b7]);
    const broken = makeResult([a7, b7]);
    if (broken.kind === 'analyzed') broken.result.mcqs[8] = { ...broken.result.mcqs[8], correctIndex: 7 };
    let threw = false;
    try {
      await persistAnalysis(room7, broken);
    } catch {
      threw = true;
    }
    check('the save fails (the database rejects the bad question)', threw);
    check('...no report, no feedback, no questions were kept', (await count('room_ai_reports', room7)) === 0 && (await count('user_room_feedback', room7)) === 0 && (await count('room_mcqs', room7)) === 0);
    check('...ELO and rated calls are untouched', (await userRow(ALICE)).elo_rating === 1200 && (await userRow(ALICE)).total_rated_calls === 0);
    const st7 = await roomState(room7);
    check('...and the job is still PROCESSING, so it can be retried', st7.outbox === 'PROCESSING' && st7.ai_status === 'PENDING', JSON.stringify(st7));

    section('7. Jobs a worker does not hold');
    const a8: Player = { id: ALICE, name: 'Alice', elo: 1200, score: 80 };
    const b8: Player = { id: BOB, name: 'Bob', elo: 1200, score: 60 };
    const room8 = await makeRoom(true, 'ONE_ON_ONE', [a8, b8], 'PENDING');
    const save8 = await persistAnalysis(room8, makeResult([a8, b8]));
    check('a job nobody has claimed is not saved', save8.applied === false && (await count('room_ai_reports', room8)) === 0 && (await userRow(ALICE)).elo_rating === 1200, String(save8.skippedReason));
    const room9 = await makeRoom(true, 'ONE_ON_ONE', [a8, b8], 'NONE');
    const save9 = await persistAnalysis(room9, makeResult([a8, b8]));
    check('a room without an outbox row is not saved', save9.applied === false, String(save9.skippedReason));
  } catch (err) {
    failed++;
    console.error('Test crashed:', err);
  } finally {
    await pool.query('DELETE FROM user_ai_memory WHERE user_id = ANY($1::uuid[])', [[ALICE, BOB, CAROL]]);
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
