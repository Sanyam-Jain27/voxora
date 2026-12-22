import { generateJson, LlmMeta } from '../llm';
import { TransientError } from '../../utils/jobErrors';
import { CoachOutput, DomainOutput, SynthOutput, coachSchema, domainSchema, synthSchema } from './schemas';
import { checkDomainQuotes, checkSynth, speakingStats } from './checks';
import { COACH_SYSTEM, DOMAIN_SYSTEM, SYNTH_SYSTEM, coachPrompt, domainPrompt, synthPrompt } from './prompts';
import { PipelineInput } from './types';

export interface AgentResult<T> {
  data: T;
  meta: LlmMeta;
}

export type CoachResult = {
  speakers: (CoachOutput['speakers'][number] & { participationWeight: number })[];
};

// Keeps one entry per known participant and makes sure nobody is missing.
function oneEachAndComplete<T extends { userId: string }>(agent: string, input: PipelineInput, list: T[]): T[] {
  const known = new Set(input.participants.map((p) => p.userId));
  const byId = new Map<string, T>();
  for (const item of list) {
    if (known.has(item.userId) && !byId.has(item.userId)) byId.set(item.userId, item);
  }
  const missing = input.participants.filter((p) => !byId.has(p.userId));
  if (missing.length > 0) {
    throw new TransientError(agent + ' did not cover: ' + missing.map((p) => p.displayName).join(', '));
  }
  return input.participants.map((p) => byId.get(p.userId)!);
}

export async function runCoach(input: PipelineInput): Promise<AgentResult<CoachResult>> {
  const { data, meta } = await generateJson(coachSchema, {
    system: COACH_SYSTEM,
    user: coachPrompt(input),
    temperature: 0.2,
  });
  const shares = speakingStats(input).shares;
  const speakers = oneEachAndComplete('the Communication Coach', input, data.speakers).map((s) => ({
    ...s,
    communicationScore: Math.round(s.communicationScore),
    participationWeight: shares.get(s.userId) ?? 0,
  }));
  return { data: { speakers }, meta };
}

export async function runDomain(input: PipelineInput): Promise<AgentResult<DomainOutput>> {
  const { data, meta } = await generateJson(domainSchema, {
    system: DOMAIN_SYSTEM,
    user: domainPrompt(input),
    temperature: 0.2,
  });
  const speakers = oneEachAndComplete('the Domain Reviewer', input, data.speakers).map((s) => ({
    ...s,
    domainScore: Math.round(s.domainScore),
  }));
  // Quotes that are not really in that person's words are dropped here.
  return { data: checkDomainQuotes(input, { ...data, speakers }), meta };
}

export async function runSynth(
  input: PipelineInput,
  coach: CoachResult,
  domain: DomainOutput,
  previousIssues: string[] = []
): Promise<AgentResult<SynthOutput> & { issues: string[] }> {
  const { data, meta } = await generateJson(synthSchema, {
    system: SYNTH_SYSTEM,
    user: synthPrompt(input, coach, domain, previousIssues),
    temperature: 0.4,
    maxOutputTokens: 12000,
  });
  return { data, meta, issues: checkSynth(input, data) };
}

import { CriticOutput, criticSchema } from './schemas';
import { CRITIC_SYSTEM, criticPrompt } from './prompts';

export async function runCritic(
  input: PipelineInput,
  coach: CoachResult,
  domain: DomainOutput,
  synth: SynthOutput
): Promise<AgentResult<CriticOutput>> {
  return generateJson(criticSchema, {
    system: CRITIC_SYSTEM,
    user: criticPrompt(input, coach, domain, synth),
    temperature: 0.1,
  });
}
