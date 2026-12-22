import { PipelineInput } from '../../services/ai/types';

export const ALICE = '11111111-1111-4111-8111-111111111111';
export const BOB = '22222222-2222-4222-8222-222222222222';
export const CAROL = '33333333-3333-4333-8333-333333333333';

const names: Record<string, string> = { [ALICE]: 'Alice', [BOB]: 'Bob', [CAROL]: 'Carol' };

function seg(id: string, text: string) {
  return { userId: id, displayName: names[id], text, timestamp: '2026-12-19T10:00:00.000Z', isFinal: true };
}

const lines: [string, string][] = [
  [ALICE, 'I believe soft skills matter more, because technical skills can be taught, but attitude and communication cannot.'],
  [BOB, 'Um, I disagree. If you cannot code, no amount of communication will ship the product.'],
  [CAROL, 'Both matter, but I think it depends on the career stage. Freshers need technical depth first.'],
  [ALICE, 'A Harvard study found that eighty five percent of job success comes from soft skills, so the data is clear.'],
  [BOB, 'That sounds high. And, like, I would say, you know, hiring tests are all technical anyway.'],
  [CAROL, 'Hiring tests are technical, yes, but promotions usually depend on how you work with people.'],
  [ALICE, 'Exactly. Managers get promoted for leading teams, not for writing the cleverest code.'],
  [BOB, 'But without strong technical people there is no team to lead. Companies like Google started as pure engineering.'],
  [CAROL, 'Fair point. Maybe the real question is which skill is the bottleneck at a given moment.'],
  [ALICE, 'Yes, and for most teams today, miscommunication is the bottleneck, not lack of algorithms.'],
  [BOB, 'I partly agree, but, um, that is only true after you pass a minimum technical bar.'],
  [CAROL, 'So we agree on a minimum bar, and above it soft skills become the differentiator.'],
  [ALICE, 'That is a good summary. I would add that soft skills like feedback and negotiation can be practised deliberately.'],
  [BOB, 'True, though technical skills also need deliberate practice, for example through code reviews.'],
  [CAROL, 'Code reviews are actually a soft skill and a technical skill at the same time.'],
  [ALICE, 'Great example. So my final view is soft skills decide the ceiling, technical skills decide the floor.'],
  [BOB, 'I like that, but I still think the floor is harder to raise for beginners.'],
  [CAROL, 'In conclusion, the answer is context dependent, but communication multiplies technical ability.'],
];

const people = [
  { userId: ALICE, displayName: 'Alice' },
  { userId: BOB, displayName: 'Bob' },
  { userId: CAROL, displayName: 'Carol' },
];

export const gdCall: PipelineInput = {
  roomId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  mode: 'GD',
  isRated: true,
  durationMinutes: 10,
  topic: 'Soft skills matter more than technical skills',
  matchedTopic: { title: 'Soft skills matter more than technical skills', category: 'Career' },
  participants: people,
  segments: lines.map(([id, text]) => seg(id, text)),
  memories: {
    [ALICE]: {
      recurringWeaknesses: ['Quotes statistics without naming a source', 'Interrupts others'],
      improvedAreas: [],
      masteredTopics: [],
      recentFocus: ['Back claims with evidence'],
    },
    [BOB]: {
      recurringWeaknesses: ['Uses filler words like um and like'],
      improvedAreas: ['Structures answers with examples'],
      masteredTopics: [],
      recentFocus: ['Cut filler words'],
    },
  },
};

export const shortCall: PipelineInput = {
  ...gdCall,
  roomId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  participants: people.slice(0, 2),
  segments: lines.slice(0, 4).map(([id, text]) => seg(id, text)),
};

export const quietPersonCall: PipelineInput = {
  ...gdCall,
  roomId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  segments: [
    ...lines.slice(0, 2),
    ...lines.slice(3, 4),
    ...lines.slice(4, 5),
    ...lines.slice(6, 8),
    ...lines.slice(9, 11),
  ].map(([id, text]) => seg(id, text)),
};

import { SynthOutput } from '../../services/ai/schemas';

// A hand-made correct Synthesizer answer, used by tests that must not call any AI.
export function makeGoodSynth(input: PipelineInput): SynthOutput {
  const text = (i: number) => input.segments[i].text;
  const mcq = (userId: string | null, i: number) => ({
    userId,
    question: 'In the discussion this was said: "' + text(i) + '" - what does it show?',
    options: ['A point that was made', 'Something nobody said', 'An unrelated topic', 'A silent moment'],
    correctIndex: 0,
    explanation: 'The segment says: ' + text(i),
    groundedSegmentIndex: i,
  });
  const shared = [3, 4, 5, 6, 7].map((i) => mcq(null, i));
  const personal = input.participants.flatMap((p, k) => [mcq(p.userId, k + 3), mcq(p.userId, k + 9)]);
  return {
    roomSummary: 'A discussion about soft skills and technical skills.',
    overallFeedback: 'The group reached a balanced conclusion about both skill types.',
    perUser: input.participants.map((p) => ({
      userId: p.userId,
      strengths: ['Clear opening'],
      improvements: ['Name your sources'],
      revisionNote: { title: 'Revision for ' + p.displayName, markdown: '## What went well\n' + 'x'.repeat(250), keyTakeaways: ['a', 'b', 'c'] },
      updatedMemory: { recurringWeaknesses: [], improvedAreas: [], masteredTopics: [], recentFocus: 'Cite sources' },
    })),
    mcqs: [...shared, ...personal],
  };
}

// The sample discussion, spoken by three real user ids (used by the end-to-end test).
export function realSegments(ids: { alice: string; bob: string; carol: string }) {
  const map: Record<string, string> = { [ALICE]: ids.alice, [BOB]: ids.bob, [CAROL]: ids.carol };
  return lines.map(([id, text]) => ({
    userId: map[id],
    displayName: names[id],
    text,
    timestamp: new Date().toISOString(),
    isFinal: true,
  }));
}
