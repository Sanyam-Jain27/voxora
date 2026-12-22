import { PoolClient } from 'pg';
import { eloCfg } from '../../config/elo';
import { PermanentError } from '../../utils/jobErrors';
import { withTransaction } from '../rooms';
import { computeElo, EloChange } from './elo';
import { AnalyzeOutcome, PipelineResult } from './pipeline';
import { PROMPT_VERSION } from './prompts';

export interface SaveReport {
  applied: boolean;
  skippedReason: string | null;
  elo: EloChange[];
}

const skip = (reason: string): SaveReport => ({ applied: false, skippedReason: reason, elo: [] });
const json = (v: unknown) => JSON.stringify(v ?? null);

async function insertReport(client: PoolClient, roomId: string, outcome: AnalyzeOutcome): Promise<boolean> {
  let provider = 'none';
  let model = 'none';
  let summary: string;
  let feedback: string;
  let insufficient = false;
  let retries = 0;
  let raw: unknown;

  if (outcome.kind === 'insufficient') {
    summary = 'Not enough speech to analyse this call: ' + outcome.reason + '.';
    feedback = summary + ' Ratings were not changed.';
    insufficient = true;
    raw = { insufficientReason: outcome.reason };
  } else {
    const r = outcome.result;
    const synthRun = [...r.usage].reverse().find((u) => u.agent === 'synth');
    provider = synthRun?.provider ?? 'unknown';
    model = synthRun?.model ?? 'unknown';
    summary = r.roomSummary;
    feedback = r.overallFeedback;
    retries = r.criticRetries;
    raw = {
      usage: r.usage,
      remainingIssues: r.remainingIssues,
      removedMcqs: r.removedMcqs,
      criticSkipped: r.criticSkipped,
      coach: r.raw.coach,
      domain: r.raw.domain,
      synth: r.raw.synth,
    };
  }

  const res = await client.query(
    'INSERT INTO room_ai_reports (room_id, provider, model, prompt_version, summary, overall_feedback, ' +
      'insufficient_speech, critic_retries, raw_output_json) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb) ' +
      'ON CONFLICT (room_id) DO NOTHING RETURNING id',
    [roomId, provider, model, PROMPT_VERSION, summary, feedback, insufficient, retries, json(raw)]
  );
  return (res.rowCount ?? 0) > 0;
}

export async function persistAnalysis(roomId: string, outcome: AnalyzeOutcome): Promise<SaveReport> {
  return withTransaction(async (client) => {
    const room = await client.query('SELECT is_rated FROM rooms WHERE id = $1 FOR UPDATE', [roomId]);
    if (room.rowCount === 0) throw new PermanentError('room ' + roomId + ' does not exist');
    const isRated: boolean = room.rows[0].is_rated;

    // Only the worker that holds the job may save, and only once.
    const ob = await client.query('SELECT id, status FROM ai_outbox WHERE room_id = $1 FOR UPDATE', [roomId]);
    if (ob.rowCount === 0) return skip('there is no outbox row for this room');
    if (ob.rows[0].status !== 'PROCESSING') return skip('the job is ' + ob.rows[0].status + ', not PROCESSING');

    if (!(await insertReport(client, roomId, outcome))) return skip('a report already exists');

    let elo: EloChange[] = [];
    if (outcome.kind === 'analyzed') {
      await saveUserMaterial(client, roomId, outcome.result);
      if (isRated) elo = await settleElo(client, roomId, outcome.result);
    }

    await client.query("UPDATE ai_outbox SET status = 'COMPLETED' WHERE id = $1", [ob.rows[0].id]);
    await client.query("UPDATE rooms SET ai_status = 'COMPLETED', ai_error_message = NULL WHERE id = $1", [roomId]);
    return { applied: true, skippedReason: null, elo };
  });
}

async function saveUserMaterial(client: PoolClient, roomId: string, result: PipelineResult): Promise<void> {
  for (const u of result.users) {
    await client.query(
      'INSERT INTO user_room_feedback (room_id, user_id, communication_score, domain_score, overall_score, ' +
        'strengths_json, improvements_json, grounded_quotes_json) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb) ' +
        'ON CONFLICT (room_id, user_id) DO UPDATE SET communication_score = EXCLUDED.communication_score, ' +
        'domain_score = EXCLUDED.domain_score, overall_score = EXCLUDED.overall_score, ' +
        'strengths_json = EXCLUDED.strengths_json, improvements_json = EXCLUDED.improvements_json, ' +
        'grounded_quotes_json = EXCLUDED.grounded_quotes_json',
      [roomId, u.userId, u.communicationScore, u.domainScore, u.overallScore, json(u.strengths), json(u.improvements), json(u.groundedQuotes)]
    );

    await client.query(
      'INSERT INTO user_revision_notes (room_id, user_id, title, markdown_notes, key_takeaways_json) ' +
        'VALUES ($1, $2, $3, $4, $5::jsonb) ON CONFLICT (room_id, user_id) DO UPDATE SET ' +
        'title = EXCLUDED.title, markdown_notes = EXCLUDED.markdown_notes, key_takeaways_json = EXCLUDED.key_takeaways_json',
      [roomId, u.userId, u.revisionNote.title, u.revisionNote.markdown, json(u.revisionNote.keyTakeaways)]
    );

    const m = u.updatedMemory;
    await client.query(
      'INSERT INTO user_ai_memory (user_id, recurring_weaknesses_json, improved_areas_json, mastered_topics_json, ' +
        'recent_focus_json, last_room_id) VALUES ($1, $2::jsonb, $3::jsonb, $4::jsonb, $5::jsonb, $6) ' +
        'ON CONFLICT (user_id) DO UPDATE SET recurring_weaknesses_json = EXCLUDED.recurring_weaknesses_json, ' +
        'improved_areas_json = EXCLUDED.improved_areas_json, mastered_topics_json = EXCLUDED.mastered_topics_json, ' +
        'recent_focus_json = EXCLUDED.recent_focus_json, last_room_id = EXCLUDED.last_room_id, updated_at = NOW()',
      [u.userId, json(m.recurringWeaknesses), json(m.improvedAreas), json(m.masteredTopics), json(m.recentFocus), roomId]
    );
  }

  await client.query('DELETE FROM room_mcqs WHERE room_id = $1', [roomId]);
  for (const q of result.mcqs) {
    await client.query(
      'INSERT INTO room_mcqs (room_id, user_id, question, options_json, correct_index, explanation, grounded_segment_index) ' +
        'VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7)',
      [roomId, q.userId, q.question, json(q.options), q.correctIndex, q.explanation, q.groundedSegmentIndex]
    );
  }
}

// ELO is computed here from the saved scores. The AI never writes a rating.
async function settleElo(client: PoolClient, roomId: string, result: PipelineResult): Promise<EloChange[]> {
  const rows = await client.query(
    'SELECT DISTINCT ON (user_id) user_id, elo_before FROM room_participants WHERE room_id = $1 ORDER BY user_id, joined_at',
    [roomId]
  );
  const score = new Map<string, number>(result.users.map((u) => [u.userId, u.overallScore]));
  const players = rows.rows
    .filter((r) => score.has(r.user_id))
    .map((r) => ({ userId: r.user_id as string, rating: r.elo_before as number, score: score.get(r.user_id)! }));

  const changes = computeElo(players);
  for (const c of changes) {
    await client.query('UPDATE room_participants SET elo_after = $3 WHERE room_id = $1 AND user_id = $2', [roomId, c.userId, c.after]);
    await client.query(
      'UPDATE users SET elo_rating = GREATEST($3::int, elo_rating + $2::int), total_rated_calls = total_rated_calls + 1 WHERE id = $1',
      [c.userId, c.delta, eloCfg.floor]
    );
  }
  return changes;
}
