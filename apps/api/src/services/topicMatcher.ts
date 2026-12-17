import { pool } from '../db/pool';
import { normalizeText } from '../utils/text';

export interface TopicRow {
  id: string;
  title: string;
  slug: string;
  category: string;
  keywords: string[];
}

export interface ScoredTopic {
  topic: TopicRow;
  score: number;
}

export interface TopicMatchResult {
  normalizedInput: string;
  isExactMatch: boolean;
  matchScore: number;
  matchedTopic: TopicRow | null;
  alternatives: ScoredTopic[];
}

// Below this score we say "no close topic found".
export const MIN_MATCH_SCORE = 0.12;

const STOPWORDS = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'be', 'been', 'of', 'to', 'in', 'on', 'for',
  'and', 'or', 'than', 'that', 'this', 'with', 'as', 'at', 'by', 'it', 'its', 'from',
  'should', 'would', 'will', 'can', 'do', 'does',
]);

function tokens(s: string): string[] {
  return normalizeText(s)
    .split(' ')
    .filter((t) => t.length > 0 && !STOPWORDS.has(t));
}

function jaccard(a: string[], b: string[]): number {
  const A = new Set(a);
  const B = new Set(b);
  if (A.size === 0 || B.size === 0) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

function trigrams(s: string): Set<string> {
  const padded = '  ' + s + ' ';
  const set = new Set<string>();
  for (let i = 0; i < padded.length - 2; i++) set.add(padded.slice(i, i + 3));
  return set;
}

function trigramSimilarity(a: string, b: string): number {
  const A = trigrams(a);
  const B = trigrams(b);
  if (A.size === 0 || B.size === 0) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return (2 * inter) / (A.size + B.size);
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const curr = [i];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = curr;
  }
  return prev[n];
}

function levenshteinSimilarity(a: string, b: string): number {
  const max = Math.max(a.length, b.length);
  if (max === 0) return 1;
  return 1 - levenshtein(a, b) / max;
}

function scoreTopic(normalizedInput: string, inputTokens: string[], topic: TopicRow): number {
  const normTitle = normalizeText(topic.title);
  if (normTitle === normalizedInput) return 1;

  const titleTokens = tokens(topic.title);
  const vocabulary = new Set<string>(titleTokens);
  for (const k of topic.keywords) for (const t of tokens(k)) vocabulary.add(t);

  const tokenScore = jaccard(inputTokens, titleTokens);
  const trigramScore = trigramSimilarity(normalizedInput, normTitle);
  const editScore = levenshteinSimilarity(normalizedInput, normTitle);

  let coverage = 0;
  if (inputTokens.length > 0) {
    const hits = inputTokens.filter((t) => vocabulary.has(t)).length;
    coverage = hits / inputTokens.length;
  }

  const score = 0.35 * tokenScore + 0.25 * trigramScore + 0.2 * editScore + 0.2 * coverage;
  return Math.min(0.999, Math.round(score * 1000) / 1000);
}

export function matchTopic(input: string, topics: TopicRow[]): TopicMatchResult {
  const normalizedInput = normalizeText(input);
  const empty: TopicMatchResult = {
    normalizedInput,
    isExactMatch: false,
    matchScore: 0,
    matchedTopic: null,
    alternatives: [],
  };
  if (!normalizedInput || topics.length === 0) return empty;

  const inputTokens = tokens(input);
  const scored: ScoredTopic[] = topics
    .map((topic) => ({ topic, score: scoreTopic(normalizedInput, inputTokens, topic) }))
    .sort((a, b) => b.score - a.score || a.topic.title.localeCompare(b.topic.title));

  const best = scored[0];
  if (best.score < MIN_MATCH_SCORE) return { ...empty, alternatives: scored.slice(0, 3) };

  return {
    normalizedInput,
    isExactMatch: best.score === 1,
    matchScore: best.score,
    matchedTopic: best.topic,
    alternatives: scored.slice(1, 4),
  };
}

export async function loadActiveTopics(): Promise<TopicRow[]> {
  const res = await pool.query(
    'SELECT id, title, slug, category, keywords FROM topics WHERE is_active = TRUE'
  );
  return res.rows as TopicRow[];
}

export async function findBestTopic(input: string): Promise<TopicMatchResult> {
  return matchTopic(input, await loadActiveTopics());
}
