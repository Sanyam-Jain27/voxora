import { pool } from '../db/pool';
import { HttpError } from '../utils/errors';

export const AI_NOTICE = 'This feedback was written by AI and can contain mistakes. Please check facts at their original source.';

type Status = 'call_in_progress' | 'no_analysis' | 'pending' | 'processing' | 'failed' | 'completed';

async function assertParticipant(roomId: string, userId: string): Promise<void> {
  const r = await pool.query('SELECT 1 FROM room_participants WHERE room_id = $1 AND user_id = $2 LIMIT 1', [roomId, userId]);
  // Not in the room, or no such room: the answer is the same, so nobody can probe room ids.
  if (r.rowCount === 0) throw new HttpError(404, 'Report not found');
}

async function loadRoom(roomId: string) {
  const r = await pool.query(
    'SELECT r.id, r.mode, r.is_rated, r.duration_minutes, r.topic, r.call_status, r.ended_at, r.ai_status, r.ai_error_message, ' +
      't.title AS matched_title, t.category AS matched_category, o.status AS outbox_status ' +
      'FROM rooms r LEFT JOIN topics t ON t.id = r.matched_topic_id LEFT JOIN ai_outbox o ON o.room_id = r.id WHERE r.id = $1',
    [roomId]
  );
  if (r.rowCount === 0) throw new HttpError(404, 'Report not found');
  return r.rows[0];
}

function statusOf(row: any): Status {
  if (row.call_status === 'WAITING' || row.call_status === 'ACTIVE') return 'call_in_progress';
  if (row.call_status === 'ENDED') return 'no_analysis';
  if (row.ai_status === 'FAILED') return 'failed';
  if (row.ai_status === 'COMPLETED') return 'completed';
  return row.outbox_status === 'PROCESSING' ? 'processing' : 'pending';
}

function roomView(row: any) {
  return {
    id: row.id,
    mode: row.mode,
    isRated: row.is_rated,
    durationMinutes: row.duration_minutes,
    topic: row.topic,
    matchedTopic: row.matched_title ? { title: row.matched_title, category: row.matched_category } : null,
    callStatus: row.call_status,
    endedAt: row.ended_at,
  };
}

export async function loadMcqs(roomId: string, userId: string, answers: boolean) {
  const r = await pool.query(
    'SELECT id, user_id, question, options_json, correct_index, explanation, grounded_segment_index FROM room_mcqs ' +
      'WHERE room_id = $1 AND (user_id IS NULL OR user_id = $2) ORDER BY (user_id IS NOT NULL), created_at, id',
    [roomId, userId]
  );
  return r.rows.map((m) => ({
    id: m.id,
    scope: m.user_id ? 'personal' : 'shared',
    question: m.question,
    options: m.options_json,
    segmentIndex: m.grounded_segment_index,
    ...(answers ? { correctIndex: m.correct_index, explanation: m.explanation } : {}),
  }));
}

export async function getMcqs(roomId: string, userId: string, answers: boolean) {
  await assertParticipant(roomId, userId);
  const row = await loadRoom(roomId);
  const status = statusOf(row);
  const mcqs = status === 'completed' ? await loadMcqs(roomId, userId, answers) : [];
  return { status, aiGenerated: true, notice: AI_NOTICE, mcqs };
}

export async function getReport(roomId: string, userId: string) {
  await assertParticipant(roomId, userId);
  const row = await loadRoom(roomId);
  const status = statusOf(row);
  const base = { room: roomView(row), aiGenerated: true, notice: AI_NOTICE };

  if (status === 'failed') return { status, error: row.ai_error_message, ...base };
  if (status !== 'completed') return { status, ...base };

  const rep = await pool.query(
    'SELECT summary, overall_feedback, insufficient_speech, provider, model, created_at FROM room_ai_reports WHERE room_id = $1',
    [roomId]
  );
  if (rep.rowCount === 0) return { status: 'pending' as Status, ...base };
  const report = rep.rows[0];
  const insufficient: boolean = report.insufficient_speech;

  const parts = await pool.query(
    'SELECT DISTINCT ON (rp.user_id) rp.user_id, u.display_name, rp.elo_before, rp.elo_after, f.overall_score, ' +
      'f.communication_score, f.domain_score, f.strengths_json, f.improvements_json, f.grounded_quotes_json ' +
      'FROM room_participants rp JOIN users u ON u.id = rp.user_id ' +
      'LEFT JOIN user_room_feedback f ON f.room_id = rp.room_id AND f.user_id = rp.user_id ' +
      'WHERE rp.room_id = $1 ORDER BY rp.user_id, rp.joined_at',
    [roomId]
  );
  const delta = (p: any): number | null => (p.elo_after === null ? null : p.elo_after - p.elo_before);

  const mine = parts.rows.find((p) => p.user_id === userId);
  const you =
    insufficient || !mine || mine.overall_score === null
      ? null
      : {
          communicationScore: mine.communication_score,
          domainScore: mine.domain_score,
          overallScore: mine.overall_score,
          strengths: mine.strengths_json,
          improvements: mine.improvements_json,
          groundedQuotes: mine.grounded_quotes_json,
          eloBefore: mine.elo_before,
          eloAfter: mine.elo_after,
          eloDelta: delta(mine),
        };

  return {
    status: (insufficient ? 'insufficient_speech' : 'completed') as string,
    ...base,
    eloApplied: row.is_rated && !insufficient,
    report: {
      summary: report.summary,
      overallFeedback: report.overall_feedback,
      insufficientSpeech: insufficient,
      generatedBy: { provider: report.provider, model: report.model },
      generatedAt: report.created_at,
    },
    you,
    participants: parts.rows.map((p) => ({
      userId: p.user_id,
      displayName: p.display_name,
      overallScore: p.overall_score,
      eloBefore: p.elo_before,
      eloAfter: p.elo_after,
      eloDelta: delta(p),
    })),
    mcqs: insufficient ? [] : await loadMcqs(roomId, userId, true),
  };
}

export function encodeCursor(t: string, id: string): string {
  return Buffer.from(JSON.stringify({ t, id })).toString('base64url');
}

export function decodeCursor(cursor: string): { t: string; id: string } {
  try {
    const v = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof v?.t === 'string' && typeof v?.id === 'string' && !Number.isNaN(Date.parse(v.t)) && /^[0-9a-f-]{36}$/i.test(v.id)) {
      return { t: v.t, id: v.id };
    }
  } catch {}
  throw new HttpError(400, 'Invalid cursor');
}

export async function listRevisionNotes(userId: string, limit: number, cursor?: string) {
  const c = cursor ? decodeCursor(cursor) : null;
  const r = await pool.query(
    'SELECT n.id, n.room_id, n.title, n.markdown_notes, n.key_takeaways_json, n.created_at::text AS created_text, ' +
      'r.mode, r.is_rated, r.topic, f.overall_score ' +
      'FROM user_revision_notes n JOIN rooms r ON r.id = n.room_id ' +
      'LEFT JOIN user_room_feedback f ON f.room_id = n.room_id AND f.user_id = n.user_id ' +
      'WHERE n.user_id = $1 AND ($2::timestamptz IS NULL OR (n.created_at, n.id) < ($2::timestamptz, $3::uuid)) ' +
      'ORDER BY n.created_at DESC, n.id DESC LIMIT $4',
    [userId, c ? c.t : null, c ? c.id : null, limit + 1]
  );
  const hasMore = r.rows.length > limit;
  const rows = hasMore ? r.rows.slice(0, limit) : r.rows;
  const lastRow = rows[rows.length - 1];

  const mem = await pool.query(
    'SELECT recurring_weaknesses_json, improved_areas_json, mastered_topics_json, recent_focus_json, updated_at ' +
      'FROM user_ai_memory WHERE user_id = $1',
    [userId]
  );
  const m = mem.rows[0];

  return {
    aiGenerated: true,
    notice: AI_NOTICE,
    notes: rows.map((n) => ({
      id: n.id,
      roomId: n.room_id,
      title: n.title,
      markdown: n.markdown_notes,
      keyTakeaways: n.key_takeaways_json,
      createdAt: n.created_text,
      room: { mode: n.mode, isRated: n.is_rated, topic: n.topic },
      overallScore: n.overall_score,
    })),
    nextCursor: hasMore && lastRow ? encodeCursor(lastRow.created_text, lastRow.id) : null,
    progress: m
      ? {
          recurringWeaknesses: m.recurring_weaknesses_json,
          improvedAreas: m.improved_areas_json,
          masteredTopics: m.mastered_topics_json,
          recentFocus: m.recent_focus_json,
          updatedAt: m.updated_at,
        }
      : null,
  };
}
