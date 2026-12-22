import { aiCfg } from '../../config/ai';
import { speakingStats } from './checks';
import { MemoryProfile, PipelineInput } from './types';

export const PROMPT_VERSION = aiCfg.promptVersion;

export const COACH_SYSTEM = [
  'You are an experienced communication coach who reviews recorded group discussions and one-to-one debates.',
  'You judge ONLY how each person communicated, not whether their facts are right.',
  'Judge from the transcript evidence only. Be honest and specific, and do not inflate scores.',
  'Scoring from 0 to 100: 50 is an average untrained speaker, 70 is good, 85 or more is excellent, below 30 is poor.',
  'Consider clarity and structure, filler words and rambling, whether the person responded to the points of others,',
  'turn-taking balance, interruptions or dismissiveness, and how persuasive the person was.',
  'If people mix languages, keep any words you quote exactly as spoken.',
  'Reply with one JSON object only.',
].join(' ');

export const DOMAIN_SYSTEM = [
  'You are a subject-matter reviewer for discussion topics in technology, economy, society, policy and careers.',
  'You audit the CONTENT of what each person said: are the claims accurate, are the arguments well reasoned,',
  'were important trade-offs missed, and did the person drift off topic?',
  'If a statistic or study is cited without a reliable source, or is a commonly repeated myth, say so.',
  'Judge from the transcript and well-established knowledge, and never invent facts.',
  'When you doubt a statistic or a claim, call it unverified and say it needs a source. Do not name a different source, author, year or number unless you are certain.',
  'Scoring from 0 to 100: 50 is an average informed participant, 70 is good, 85 or more is excellent, below 30 is poor.',
  'Quotes must be copied exactly from the transcript. If people mix languages, keep the words as spoken.',
  'Reply with one JSON object only.',
].join(' ');

export const SYNTH_SYSTEM = [
  'You turn two expert reviews of a discussion into study material for each participant:',
  'feedback, a personal revision note, and multiple choice questions.',
  'You stay faithful to the transcript and to the reviews, and you never invent scores or facts.',
  'Write in plain, friendly English and speak to each person as "you" inside their own note.',
  'Reply with one JSON object only.',
].join(' ');

export const CRITIC_SYSTEM = [
  'You are a strict quality reviewer for study material created from a discussion transcript.',
  'You check that every multiple choice question can be answered from the transcript or the topic,',
  'that its marked correct answer is really correct and the other three are really wrong,',
  'that the explanation is consistent, that the feedback matches the scores, and that no revision note',
  'contradicts the transcript or another note, and that no note presents a doubtful claim or a specific source as established fact. Reply with one JSON object only.',
].join(' ');

function clip(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > aiCfg.maxSegmentChars ? t.slice(0, aiCfg.maxSegmentChars) + '...' : t;
}

export function renderParticipants(input: PipelineInput): string {
  return input.participants.map((p) => '- ' + p.displayName + ' (userId: ' + p.userId + ')').join('\n');
}

export function renderTranscript(input: PipelineInput): string {
  return input.segments.map((s, i) => '[' + i + '] ' + s.displayName + ': ' + clip(s.text)).join('\n');
}

function renderShares(input: PipelineInput): string {
  const stats = speakingStats(input);
  return input.participants
    .map((p) => '- ' + p.displayName + ': ' + Math.round((stats.shares.get(p.userId) ?? 0) * 100) + '% of the words')
    .join('\n');
}

function renderMemory(input: PipelineInput): string {
  return input.participants
    .map((p) => {
      const m: MemoryProfile | undefined = input.memories[p.userId];
      if (!m) return '- ' + p.displayName + ' (userId: ' + p.userId + '): no history yet';
      return (
        '- ' + p.displayName + ' (userId: ' + p.userId + '): ' +
        'recurring weaknesses: ' + JSON.stringify(m.recurringWeaknesses) +
        '; improved areas: ' + JSON.stringify(m.improvedAreas) +
        '; mastered topics: ' + JSON.stringify(m.masteredTopics) +
        '; recent focus: ' + JSON.stringify(m.recentFocus)
      );
    })
    .join('\n');
}

export function renderHeader(input: PipelineInput): string {
  return [
    'Mode: ' + input.mode + ' (' + (input.isRated ? 'rated' : 'casual') + '), ' + input.durationMinutes + ' minutes',
    'Topic typed by the host: ' + (input.topic ?? '(none)'),
    'Closest curated topic: ' + (input.matchedTopic ? input.matchedTopic.title + ' [' + input.matchedTopic.category + ']' : '(none)'),
    '',
    'Participants:',
    renderParticipants(input),
    '',
    'Transcript (every line starts with its segment index):',
    renderTranscript(input),
  ].join('\n');
}

export function coachPrompt(input: PipelineInput): string {
  return [
    renderHeader(input),
    '',
    'Speaking share (counted by us, do not recount):',
    renderShares(input),
    '',
    'Return JSON exactly in this shape:',
    '{"speakers":[{"userId":"<userId from Participants>","communicationScore":<0-100>,"strengths":["<one specific sentence>"],"improvements":["<one specific sentence>"],"segmentRefs":[<segment indexes that show your points>]}]}',
    'Give exactly one entry for each participant. Every strength and improvement must refer to something the person actually said or did.',
  ].join('\n');
}

export function domainPrompt(input: PipelineInput): string {
  return [
    renderHeader(input),
    '',
    'Return JSON exactly in this shape:',
    '{"speakers":[{"userId":"<userId from Participants>","domainScore":<0-100>,"groundedQuotes":[{"segmentIndex":<int>,"quote":"<words copied exactly from that segment>","note":"<why it is strong, weak or wrong>"}]}],"issues":{"factualErrors":["..."],"missedTradeoffs":["..."],"offTopicDrift":["..."]}}',
    'Give exactly one entry for each participant, with 1 to 3 quotes each.',
    'Each quote must be copied from a segment spoken BY THAT PERSON, and segmentIndex must be that segment.',
    'Use empty lists in "issues" when there is nothing to report.',
  ].join('\n');
}

export function synthPrompt(
  input: PipelineInput,
  coachJson: unknown,
  domainJson: unknown,
  previousIssues: string[] = []
): string {
  const lines = [
    renderHeader(input),
    '',
    'What we already know about each person from earlier calls:',
    renderMemory(input),
    '',
    'Communication review (scores are final, do not change them):',
    JSON.stringify(coachJson),
    '',
    'Content review (scores are final, do not change them):',
    JSON.stringify(domainJson),
    '',
    'Return JSON exactly in this shape:',
    '{"roomSummary":"<2-3 sentences>","overallFeedback":"<3-4 sentences about the whole discussion>",' +
      '"perUser":[{"userId":"<userId>","strengths":["..."],"improvements":["..."],' +
      '"revisionNote":{"title":"...","markdown":"...","keyTakeaways":["..."]},' +
      '"updatedMemory":{"recurringWeaknesses":["..."],"improvedAreas":["..."],"masteredTopics":["..."],"recentFocus":"<one sentence>"}}],' +
      '"mcqs":[{"userId":"<userId or null>","question":"...","options":["A","B","C","D"],"correctIndex":<0-3>,"explanation":"...","groundedSegmentIndex":<int>}]}',
    '',
    'Rules:',
    '- Exactly one perUser entry for each participant.',
    '- strengths and improvements: merge the best points of both reviews into 2 to 4 short sentences each.',
    '- revisionNote.markdown: 150 to 350 words, with the headings "## What went well", "## What to improve", "## Practice for next time" (2 or 3 concrete exercises) and "## Facts to double-check" (widely established facts about the topic, and claims from the call that should be checked at their source; never state a replacement source).',
    '- keyTakeaways: 3 to 5 short sentences.',
    '- updatedMemory: start from the history above. Move a weakness to improvedAreas if this call shows it is fixed. Add new repeating problems to recurringWeaknesses. Keep each list under 6 short items.',
    '- mcqs: exactly ' + aiCfg.sharedMcqCount + ' shared questions with userId null, plus exactly ' + aiCfg.personalMcqCount + ' personal questions for EACH participant (userId set to that person).',
    '- Personal questions target that person\'s improvement areas and recurring weaknesses. Each personal question must point (groundedSegmentIndex) to a segment spoken by that same person and refer to what they said there, for example a stronger way to phrase it.',
    '- Every question has 4 different options with exactly one correct answer; vary the position of the correct answer; never use "all of the above".',
    '- groundedSegmentIndex is the segment of the transcript the question is about, and the question must use words from that segment.',
    '- Questions test understanding of the ideas, arguments and facts discussed, for example which argument supports which claim, what the strongest counterpoint is, or which fact is correct. Do not ask who said what, and do not write "according to the first segment". Every question must make sense on its own.',
    '- In the feedback and in Facts to double-check, only state facts that are widely established. For a doubtful claim write that it is unverified and should be checked at its source. Never add a specific source, author, year or number that is not already in the reviews.',
  ];
  if (previousIssues.length > 0) {
    lines.push('', 'A reviewer rejected your previous answer for these reasons. Fix every one of them:');
    for (const issue of previousIssues) lines.push('- ' + issue);
  }
  return lines.join('\n');
}

export function criticPrompt(input: PipelineInput, coachJson: unknown, domainJson: unknown, synthJson: unknown): string {
  return [
    renderHeader(input),
    '',
    'Communication review:',
    JSON.stringify(coachJson),
    '',
    'Content review:',
    JSON.stringify(domainJson),
    '',
    'Study material to check:',
    JSON.stringify(synthJson),
    '',
    'Return JSON exactly in this shape:',
    '{"verdict":"pass" or "fail","issues":[{"area":"mcq" or "feedback" or "notes" or "scores" or "other","detail":"<what is wrong and where>"}]}',
    'Use "fail" only for real problems (a wrong correct answer, a question that cannot be answered from the discussion or topic, feedback that contradicts the scores). Minor style issues are not failures.',
  ].join('\n');
}
