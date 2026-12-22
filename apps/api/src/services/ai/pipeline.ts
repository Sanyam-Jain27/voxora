import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { aiCfg } from '../../config/ai';
import { TransientError } from '../../utils/jobErrors';
import { LlmMeta } from '../llm';
import { CoachResult, runCoach, runCritic, runDomain, runSynth } from './agents';
import { insufficientSpeech, sanitizeSynth } from './checks';
import { CriticOutput, DomainOutput, SynthOutput } from './schemas';
import { MemoryProfile, PipelineInput } from './types';

export interface Run<T> {
  data: T;
  meta?: LlmMeta;
}

// The four agents, passed in so tests can replace them with fakes.
export interface AgentDeps {
  coach: (input: PipelineInput) => Promise<Run<CoachResult>>;
  domain: (input: PipelineInput) => Promise<Run<DomainOutput>>;
  synth: (
    input: PipelineInput,
    coach: CoachResult,
    domain: DomainOutput,
    previousIssues: string[]
  ) => Promise<Run<SynthOutput> & { issues: string[] }>;
  critic: (input: PipelineInput, coach: CoachResult, domain: DomainOutput, synth: SynthOutput) => Promise<Run<CriticOutput>>;
}

export const realDeps: AgentDeps = { coach: runCoach, domain: runDomain, synth: runSynth, critic: runCritic };

export interface UsageEntry {
  agent: string;
  provider?: string;
  model?: string;
  fellBack?: boolean;
  startedAt: number;
  endedAt: number;
  inputTokens?: number;
  outputTokens?: number;
  failures?: string[];
}

const last = <T>(_a: T, b: T): T => b;

const State = Annotation.Root({
  input: Annotation<PipelineInput>(),
  coach: Annotation<CoachResult | null>({ reducer: last, default: () => null }),
  domain: Annotation<DomainOutput | null>({ reducer: last, default: () => null }),
  synth: Annotation<SynthOutput | null>({ reducer: last, default: () => null }),
  synthIssues: Annotation<string[]>({ reducer: last, default: () => [] }),
  criticIssues: Annotation<string[]>({ reducer: last, default: () => [] }),
  criticRetries: Annotation<number>({ reducer: last, default: () => 0 }),
  criticSkipped: Annotation<boolean>({ reducer: last, default: () => false }),
  accepted: Annotation<boolean>({ reducer: last, default: () => false }),
  usage: Annotation<UsageEntry[]>({ reducer: (a, b) => a.concat(b), default: () => [] }),
});
type S = typeof State.State;

function entry(agent: string, startedAt: number, meta?: LlmMeta): UsageEntry {
  return {
    agent,
    provider: meta?.provider,
    model: meta?.model,
    fellBack: meta?.fellBack,
    startedAt,
    endedAt: Date.now(),
    inputTokens: meta?.inputTokens,
    outputTokens: meta?.outputTokens,
    failures: meta?.failures,
  };
}

function buildGraph(deps: AgentDeps) {
  const coachNode = async (s: S) => {
    const t = Date.now();
    const r = await deps.coach(s.input);
    return { coach: r.data, usage: [entry('coach', t, r.meta)] };
  };

  const domainNode = async (s: S) => {
    const t = Date.now();
    const r = await deps.domain(s.input);
    return { domain: r.data, usage: [entry('domain', t, r.meta)] };
  };

  // On a retry, criticIssues holds the problems found in the previous attempt.
  const synthNode = async (s: S) => {
    const t = Date.now();
    const r = await deps.synth(s.input, s.coach!, s.domain!, s.criticIssues);
    return { synth: r.data, synthIssues: r.issues, usage: [entry('synth', t, r.meta)] };
  };

  const criticNode = async (s: S) => {
    const t = Date.now();
    let issues: string[] = [...s.synthIssues];
    let skipped = false;
    let meta: LlmMeta | undefined;

    // The AI critic only runs when the code checks found nothing (no point judging broken material).
    if (issues.length === 0) {
      try {
        const r = await deps.critic(s.input, s.coach!, s.domain!, s.synth!);
        meta = r.meta;
        if (r.data.verdict === 'fail') {
          issues = r.data.issues.map((i) => i.area + ': ' + i.detail);
          if (issues.length === 0) issues = ['other: the reviewer rejected the material without giving details'];
        }
      } catch (err) {
        skipped = true;
        console.error('Critic unavailable, accepting on code checks only:', err instanceof Error ? err.message : err);
      }
    }

    const retry = issues.length > 0 && s.criticRetries < aiCfg.maxCriticRetries;
    return {
      criticIssues: issues,
      criticRetries: retry ? s.criticRetries + 1 : s.criticRetries,
      criticSkipped: skipped || s.criticSkipped,
      accepted: !retry,
      usage: [entry('critic', t, meta)],
    };
  };

  return new StateGraph(State)
    .addNode('coachStep', coachNode)
    .addNode('domainStep', domainNode)
    .addNode('synthStep', synthNode)
    .addNode('criticStep', criticNode)
    .addEdge(START, 'coachStep')
    .addEdge(START, 'domainStep')
    .addEdge(['coachStep', 'domainStep'], 'synthStep')
    .addEdge('synthStep', 'criticStep')
    .addConditionalEdges('criticStep', (s: S) => (s.accepted ? END : 'synthStep'))
    .compile();
}

export interface UserResult {
  userId: string;
  communicationScore: number;
  domainScore: number;
  overallScore: number;
  participationWeight: number;
  strengths: string[];
  improvements: string[];
  groundedQuotes: { segmentIndex: number; quote: string; note: string }[];
  revisionNote: { title: string; markdown: string; keyTakeaways: string[] };
  updatedMemory: MemoryProfile;
}

export interface PipelineResult {
  roomSummary: string;
  overallFeedback: string;
  users: UserResult[];
  mcqs: SynthOutput['mcqs'];
  criticRetries: number;
  remainingIssues: string[];
  removedMcqs: number;
  criticSkipped: boolean;
  usage: UsageEntry[];
  raw: { coach: CoachResult; domain: DomainOutput; synth: SynthOutput };
}

export type AnalyzeOutcome =
  | { kind: 'insufficient'; reason: string }
  | { kind: 'analyzed'; result: PipelineResult };

function buildResult(input: PipelineInput, s: S): PipelineResult {
  const coach = s.coach!;
  const domain = s.domain!;
  const { synth, removedMcqs } = sanitizeSynth(input, s.synth!);

  const users: UserResult[] = input.participants.map((p) => {
    const c = coach.speakers.find((x) => x.userId === p.userId);
    const d = domain.speakers.find((x) => x.userId === p.userId);
    const u = synth.perUser.find((x) => x.userId === p.userId);
    if (!c || !d || !u) {
      throw new TransientError('the AI result did not cover ' + p.displayName + ' completely');
    }
    const um = u.updatedMemory;
    return {
      userId: p.userId,
      communicationScore: c.communicationScore,
      domainScore: d.domainScore,
      overallScore: Math.round(0.5 * c.communicationScore + 0.5 * d.domainScore),
      participationWeight: c.participationWeight,
      strengths: u.strengths,
      improvements: u.improvements,
      groundedQuotes: d.groundedQuotes,
      revisionNote: u.revisionNote,
      updatedMemory: {
        recurringWeaknesses: um.recurringWeaknesses.slice(0, 8),
        improvedAreas: um.improvedAreas.slice(0, 8),
        masteredTopics: um.masteredTopics.slice(0, 8),
        recentFocus: um.recentFocus ? [um.recentFocus] : [],
      },
    };
  });

  return {
    roomSummary: synth.roomSummary,
    overallFeedback: synth.overallFeedback,
    users,
    mcqs: synth.mcqs,
    criticRetries: s.criticRetries,
    remainingIssues: s.criticIssues,
    removedMcqs,
    criticSkipped: s.criticSkipped,
    usage: s.usage,
    raw: { coach, domain, synth: s.synth! },
  };
}

export async function runPipeline(input: PipelineInput, deps: AgentDeps = realDeps): Promise<PipelineResult> {
  const graph = buildGraph(deps);
  const state = await graph.invoke({ input }, { recursionLimit: 15 });
  return buildResult(input, state);
}

// The entry point the worker will use: skips the AI completely for calls without real speech.
export async function analyzeCall(input: PipelineInput, deps: AgentDeps = realDeps): Promise<AnalyzeOutcome> {
  const check = insufficientSpeech(input);
  if (check.insufficient) return { kind: 'insufficient', reason: check.reason ?? 'not enough speech' };
  return { kind: 'analyzed', result: await runPipeline(input, deps) };
}
