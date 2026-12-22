import { aiCfg } from '../../config/ai';
import { DomainOutput, McqOutput, SynthOutput } from './schemas';
import { PipelineInput } from './types';

const STOP = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'are', 'was', 'were', 'you', 'your', 'not', 'but', 'have', 'has',
  'had', 'from', 'what', 'which', 'who', 'how', 'why', 'when', 'where', 'they', 'them', 'their', 'there', 'can',
  'could', 'would', 'should', 'will', 'about', 'into', 'than', 'then', 'also', 'its', 'our', 'his', 'her',
]);

export function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const tokensOf = (s: string): string[] => normalize(s).split(' ').filter(Boolean);
const contentTokens = (s: string): string[] => tokensOf(s).filter((t) => t.length > 2 && !STOP.has(t));

export function speakingStats(input: PipelineInput) {
  const perUser = new Map<string, { segments: number; words: number }>();
  for (const p of input.participants) perUser.set(p.userId, { segments: 0, words: 0 });
  for (const s of input.segments) {
    const st = perUser.get(s.userId);
    if (!st) continue;
    st.segments++;
    st.words += s.text.trim().split(/\s+/).filter(Boolean).length;
  }
  const total = [...perUser.values()].reduce((a, b) => a + b.words, 0) || 1;
  const shares = new Map<string, number>();
  for (const [id, v] of perUser) shares.set(id, Math.round((v.words / total) * 100) / 100);
  return { perUser, shares };
}

export function insufficientSpeech(input: PipelineInput): { insufficient: boolean; reason: string | null } {
  const finals = input.segments.filter((s) => s.isFinal);
  if (finals.length < aiCfg.minTotalSegments) {
    return {
      insufficient: true,
      reason: 'only ' + finals.length + ' sentences were spoken (at least ' + aiCfg.minTotalSegments + ' are needed)',
    };
  }
  const stats = speakingStats(input);
  for (const p of input.participants) {
    const n = stats.perUser.get(p.userId)?.segments ?? 0;
    if (n < aiCfg.minSegmentsPerPerson) {
      return {
        insufficient: true,
        reason: p.displayName + (n === 0 ? ' did not speak' : ' spoke only ' + n + ' time(s)') + ' (at least ' + aiCfg.minSegmentsPerPerson + ' are needed)',
      };
    }
  }
  return { insufficient: false, reason: null };
}

// Is the quote really (almost) what was said in that segment?
export function quoteGrounded(quote: string, segmentText: string): boolean {
  const q = tokensOf(quote);
  if (q.length === 0) return false;
  const seg = new Set(tokensOf(segmentText));
  return q.filter((t) => seg.has(t)).length / q.length >= aiCfg.quoteOverlap;
}

// Does the question point to a real segment, and share real words with it?
export function mcqGrounded(mcq: McqOutput, input: PipelineInput): boolean {
  const seg = input.segments[mcq.groundedSegmentIndex];
  if (!seg) return false;
  const segWords = new Set(contentTokens(seg.text));
  const mine = new Set(contentTokens(mcq.question + ' ' + mcq.explanation + ' ' + (mcq.options[mcq.correctIndex] ?? '')));
  let shared = 0;
  for (const w of mine) if (segWords.has(w)) shared++;
  // A personal question must be about something that person actually said.
  if (mcq.userId !== null && seg.userId !== mcq.userId) return false;
  return shared >= (mcq.userId === null ? 2 : 1);
}

export function checkDomainQuotes(input: PipelineInput, domain: DomainOutput): DomainOutput {
  return {
    ...domain,
    speakers: domain.speakers.map((sp) => ({
      ...sp,
      groundedQuotes: sp.groundedQuotes.filter((q) => {
        const seg = input.segments[q.segmentIndex];
        return !!seg && seg.userId === sp.userId && quoteGrounded(q.quote, seg.text);
      }),
    })),
  };
}

// Returns a list of problems. An empty list means the answer is acceptable.
export function checkSynth(input: PipelineInput, synth: SynthOutput): string[] {
  const issues: string[] = [];
  const ids = input.participants.map((p) => p.userId);
  const idSet = new Set(ids);
  const seen = new Set<string>();

  for (const u of synth.perUser) {
    if (!idSet.has(u.userId)) issues.push('perUser has an unknown userId: ' + u.userId);
    else if (seen.has(u.userId)) issues.push('perUser has userId twice: ' + u.userId);
    seen.add(u.userId);
    if (u.revisionNote.markdown.length < 200) {
      issues.push('the revision note for ' + u.userId + ' is too short (under 200 characters)');
    }
  }
  for (const id of ids) {
    if (!seen.has(id)) issues.push('perUser is missing participant ' + id);
  }

  const shared = synth.mcqs.filter((m) => m.userId === null);
  if (shared.length !== aiCfg.sharedMcqCount) {
    issues.push('expected exactly ' + aiCfg.sharedMcqCount + ' shared questions (userId null) but got ' + shared.length);
  }
  for (const id of ids) {
    const n = synth.mcqs.filter((m) => m.userId === id).length;
    if (n !== aiCfg.personalMcqCount) {
      issues.push('expected exactly ' + aiCfg.personalMcqCount + ' personal questions for ' + id + ' but got ' + n);
    }
  }
  synth.mcqs.forEach((m, i) => {
    if (m.userId !== null && !idSet.has(m.userId)) issues.push('question ' + i + ' has an unknown userId');
    if (new Set(m.options.map((o) => normalize(o))).size !== 4) issues.push('question ' + i + ' does not have 4 different options');
    if (!input.segments[m.groundedSegmentIndex]) {
      issues.push('question ' + i + ' points to segment ' + m.groundedSegmentIndex + ', which does not exist');
    } else if (!mcqGrounded(m, input)) {
      const author = input.segments[m.groundedSegmentIndex].userId;
      issues.push(
        m.userId !== null && author !== m.userId
          ? 'question ' + i + ' is a personal question for one person but segment ' + m.groundedSegmentIndex + ' was spoken by someone else; use a segment spoken by that same person'
          : 'question ' + i + ' does not match the content of segment ' + m.groundedSegmentIndex
      );
    }
  });
  return issues;
}

// Last resort after the retries: drop questions that are not grounded instead of saving them.
export function sanitizeSynth(input: PipelineInput, synth: SynthOutput): { synth: SynthOutput; removedMcqs: number } {
  const idSet = new Set(input.participants.map((p) => p.userId));
  const keep = synth.mcqs.filter(
    (m) =>
      (m.userId === null || idSet.has(m.userId)) &&
      new Set(m.options.map((o) => normalize(o))).size === 4 &&
      mcqGrounded(m, input)
  );
  return { synth: { ...synth, mcqs: keep }, removedMcqs: synth.mcqs.length - keep.length };
}
