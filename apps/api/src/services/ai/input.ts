import { pool } from '../../db/pool';
import { aiCfg } from '../../config/ai';
import type { Transcript } from '../aiProcessor';
import { MemoryProfile, PipelineInput } from './types';

const asList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

export async function buildPipelineInput(roomId: string, transcript: Transcript): Promise<PipelineInput> {
  // A person who left and came back appears twice in the transcript: keep them once.
  const known = new Set<string>();
  const participants: { userId: string; displayName: string }[] = [];
  for (const p of transcript.participants) {
    if (known.has(p.userId)) continue;
    known.add(p.userId);
    participants.push({ userId: p.userId, displayName: p.displayName });
  }

  const segments = transcript.segments
    .filter((s) => s.isFinal && known.has(s.userId))
    .slice(0, aiCfg.maxSegments)
    .map((s) => ({ userId: s.userId, displayName: s.displayName, text: s.text, timestamp: s.timestamp, isFinal: s.isFinal }));

  // What we learned about each person in earlier calls.
  const memories: Record<string, MemoryProfile> = {};
  if (participants.length > 0) {
    const r = await pool.query(
      'SELECT user_id, recurring_weaknesses_json, improved_areas_json, mastered_topics_json, recent_focus_json ' +
        'FROM user_ai_memory WHERE user_id = ANY($1::uuid[])',
      [participants.map((p) => p.userId)]
    );
    for (const row of r.rows) {
      memories[row.user_id] = {
        recurringWeaknesses: asList(row.recurring_weaknesses_json),
        improvedAreas: asList(row.improved_areas_json),
        masteredTopics: asList(row.mastered_topics_json),
        recentFocus: asList(row.recent_focus_json),
      };
    }
  }

  const mt = transcript.matchedTopic;
  return {
    roomId,
    mode: transcript.mode,
    isRated: transcript.isRated,
    durationMinutes: transcript.durationMinutes,
    topic: transcript.topic,
    matchedTopic: mt ? { title: mt.title, category: mt.category } : null,
    participants,
    segments,
    memories,
  };
}
