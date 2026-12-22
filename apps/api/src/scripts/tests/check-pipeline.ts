export {};
import './safety';
import { TransientError } from '../../utils/jobErrors';
import { checkSynth, mcqGrounded } from '../../services/ai/checks';
import { CriticOutput, SynthOutput } from '../../services/ai/schemas';
import { AgentDeps, analyzeCall, runPipeline } from '../../services/ai/pipeline';
import { PipelineInput } from '../../services/ai/types';
import { ALICE, BOB, CAROL, gdCall, makeGoodSynth, shortCall } from './sampleCalls';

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
const info = (msg: string) => console.log('INFO  ' + msg);
const section = (t: string) => console.log('\n== ' + t + ' ==');
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Calls = { coach: number; domain: number; synth: number; critic: number; synthPrev: string[][] };
const newCalls = (): Calls => ({ coach: 0, domain: 0, synth: 0, critic: 0, synthPrev: [] });

type Plan = {
  coachDelay?: number;
  domainDelay?: number;
  coachError?: Error;
  synth?: (n: number, input: PipelineInput) => SynthOutput;
  critic?: (n: number) => CriticOutput | Error;
};

function makeDeps(calls: Calls, plan: Plan = {}): AgentDeps {
  return {
    coach: async (input) => {
      calls.coach++;
      if (plan.coachDelay) await sleep(plan.coachDelay);
      if (plan.coachError) throw plan.coachError;
      return {
        data: {
          speakers: input.participants.map((p, i) => ({
            userId: p.userId,
            communicationScore: 70 + i * 5,
            strengths: ['clear'],
            improvements: ['pace'],
            segmentRefs: [],
            participationWeight: 0.33,
          })),
        },
      };
    },
    domain: async (input) => {
      calls.domain++;
      if (plan.domainDelay) await sleep(plan.domainDelay);
      return {
        data: {
          speakers: input.participants.map((p, i) => ({ userId: p.userId, domainScore: 60 + i * 10, groundedQuotes: [] })),
          issues: { factualErrors: [], missedTradeoffs: [], offTopicDrift: [] },
        },
      };
    },
    synth: async (input, _c, _d, previous) => {
      calls.synth++;
      calls.synthPrev.push(previous);
      const data = (plan.synth ?? ((_n, inp) => makeGoodSynth(inp)))(calls.synth, input);
      return { data, issues: checkSynth(input, data) };
    },
    critic: async () => {
      calls.critic++;
      const out = (plan.critic ?? (() => ({ verdict: 'pass', issues: [] }) as CriticOutput))(calls.critic);
      if (out instanceof Error) throw out;
      return { data: out };
    },
  };
}

const badSynth = (input: PipelineInput): SynthOutput => {
  const good = makeGoodSynth(input);
  return { ...good, mcqs: good.mcqs.map((m, i) => (i === 0 ? { ...m, groundedSegmentIndex: 99 } : m)) };
};
const failVerdict: CriticOutput = { verdict: 'fail', issues: [{ area: 'mcq', detail: 'question 2 has a wrong correct answer' }] };
const passVerdict: CriticOutput = { verdict: 'pass', issues: [] };

async function main() {
  section('1. A good answer the first time');
  let calls = newCalls();
  let r = await runPipeline(gdCall, makeDeps(calls));
  check('each agent ran exactly once and there was no retry', calls.coach === 1 && calls.domain === 1 && calls.synth === 1 && calls.critic === 1 && r.criticRetries === 0, JSON.stringify(calls));
  const expected = [Math.round(0.5 * 70 + 0.5 * 60), Math.round(0.5 * 75 + 0.5 * 70), Math.round(0.5 * 80 + 0.5 * 80)];
  check('overall = 50% communication + 50% content, computed in code', r.users.map((u) => u.overallScore).join(',') === expected.join(','), r.users.map((u) => u.overallScore).join(','));
  check('nothing was removed and no problems remain', r.removedMcqs === 0 && r.remainingIssues.length === 0);
  check('memory is normalised (recentFocus becomes a list)', Array.isArray(r.users[0].updatedMemory.recentFocus) && r.users[0].updatedMemory.recentFocus[0] === 'Cite sources');

  section('2. Code checks keep failing: exactly one retry');
  calls = newCalls();
  r = await runPipeline(gdCall, makeDeps(calls, { synth: (_n, inp) => badSynth(inp) }));
  check('the Synthesizer ran twice (1 first try + 1 retry), never more', calls.synth === 2 && r.criticRetries === 1, JSON.stringify(calls));
  check('the AI critic was skipped because the code checks already failed', calls.critic === 0);
  check('the retry was told what was wrong', calls.synthPrev[1].length > 0 && calls.synthPrev[1].some((i) => i.includes('does not exist')), JSON.stringify(calls.synthPrev[1]));
  check('the first try got no problem list', calls.synthPrev[0].length === 0);
  check('the bad question was dropped instead of saved', r.removedMcqs === 1 && r.mcqs.every((m) => mcqGrounded(m, gdCall)));
  check('the remaining problems are recorded', r.remainingIssues.length > 0);

  section('3. Bad first, good second');
  calls = newCalls();
  r = await runPipeline(gdCall, makeDeps(calls, { synth: (n, inp) => (n === 1 ? badSynth(inp) : makeGoodSynth(inp)) }));
  check('one retry fixed it: 2 Synthesizer runs, 1 AI critic run', calls.synth === 2 && calls.critic === 1 && r.criticRetries === 1, JSON.stringify(calls));
  check('nothing removed, no problems left', r.removedMcqs === 0 && r.remainingIssues.length === 0);

  section('4. The AI critic finds a problem once');
  calls = newCalls();
  r = await runPipeline(gdCall, makeDeps(calls, { critic: (n) => (n === 1 ? failVerdict : passVerdict) }));
  check('Synthesizer ran twice and the critic twice', calls.synth === 2 && calls.critic === 2 && r.criticRetries === 1, JSON.stringify(calls));
  check('the critic\'s complaint reached the Synthesizer', calls.synthPrev[1].some((i) => i.includes('wrong correct answer')), JSON.stringify(calls.synthPrev[1]));
  check('no problems remain after the fix', r.remainingIssues.length === 0);

  section('5. The AI critic always complains: the retry cap holds');
  calls = newCalls();
  r = await runPipeline(gdCall, makeDeps(calls, { critic: () => failVerdict }));
  check('still only 1 retry: 2 Synthesizer runs and 2 critic runs', calls.synth === 2 && calls.critic === 2 && r.criticRetries === 1, JSON.stringify(calls));
  check('the result is still returned, with the leftover complaint recorded', r.users.length === 3 && r.remainingIssues.length > 0);

  section('6. The AI critic is down');
  calls = newCalls();
  r = await runPipeline(gdCall, makeDeps(calls, { critic: () => new TransientError('critic provider down') }));
  check('the pipeline still finishes (code checks only)', r.users.length === 3 && r.criticSkipped === true && calls.synth === 1, JSON.stringify(calls));

  section('7. Coach and Domain Reviewer run at the same time');
  calls = newCalls();
  const t0 = Date.now();
  r = await runPipeline(gdCall, makeDeps(calls, { coachDelay: 400, domainDelay: 400 }));
  const took = Date.now() - t0;
  const c = r.usage.find((u) => u.agent === 'coach')!;
  const d = r.usage.find((u) => u.agent === 'domain')!;
  check('both started before the other finished (parallel)', c.startedAt < d.endedAt && d.startedAt < c.endedAt);
  check('total time is about one delay, not two (under 750 ms)', took < 750, took + ' ms');

  section('8. Failures that must not save incomplete data');
  calls = newCalls();
  try {
    await runPipeline(gdCall, makeDeps(calls, { coachError: new TransientError('provider down') }));
    check('a failing Coach stops the pipeline with a temporary error', false, 'no error thrown');
  } catch (err) {
    check('a failing Coach stops the pipeline with a temporary error', err instanceof TransientError && String((err as Error).message).includes('provider down'), (err as Error).name + ': ' + (err as Error).message);
  }
  check('...and the Synthesizer never ran', calls.synth === 0);

  calls = newCalls();
  try {
    await runPipeline(gdCall, makeDeps(calls, { synth: (_n, inp) => ({ ...makeGoodSynth(inp), perUser: makeGoodSynth(inp).perUser.slice(0, 2) }) }));
    check('a participant missing even after the retry -> temporary error', false, 'no error thrown');
  } catch (err) {
    check('a participant missing even after the retry -> temporary error', err instanceof TransientError, (err as Error).name + ': ' + (err as Error).message);
  }
  check('...after exactly one retry', calls.synth === 2, String(calls.synth));

  section('9. Calls without real speech never reach the AI');
  calls = newCalls();
  const t1 = Date.now();
  const out = await analyzeCall(shortCall, makeDeps(calls));
  check('a short call is reported as insufficient', out.kind === 'insufficient', JSON.stringify(out));
  check('no agent ran at all', calls.coach + calls.domain + calls.synth + calls.critic === 0);
  info('decided in ' + (Date.now() - t1) + ' ms, reason: ' + (out.kind === 'insufficient' ? out.reason : ''));

  section('10. The real pipeline on a 3-person discussion (about 4 AI calls)');
  const names: Record<string, string> = { [ALICE]: 'Alice', [BOB]: 'Bob', [CAROL]: 'Carol' };
  const t2 = Date.now();
  const real = await analyzeCall(gdCall);
  const wall = Date.now() - t2;
  if (real.kind !== 'analyzed') {
    check('the real run analysed the call', false, JSON.stringify(real));
  } else {
    const res = real.result;
    check('the real run produced a result for all 3 people', res.users.length === 3);
    check('scores are between 0 and 100 and overall matches the 50/50 rule', res.users.every((u) => u.overallScore >= 0 && u.overallScore <= 100 && u.overallScore === Math.round(0.5 * u.communicationScore + 0.5 * u.domainScore)));
    check('at most 1 critic retry', res.criticRetries <= 1, String(res.criticRetries));
    check('every saved question is grounded in the transcript', res.mcqs.every((m) => mcqGrounded(m, gdCall)));
    const shared = res.mcqs.filter((m) => m.userId === null).length;
    info('questions kept: ' + res.mcqs.length + ' (' + shared + ' shared), removed: ' + res.removedMcqs + ', critic retries: ' + res.criticRetries + ', critic skipped: ' + res.criticSkipped);
    info('remaining problems: ' + JSON.stringify(res.remainingIssues));
    for (const u of res.users) {
      info(names[u.userId] + ': communication ' + u.communicationScore + ', content ' + u.domainScore + ', overall ' + u.overallScore + ', share ' + u.participationWeight);
    }
    for (const u of res.usage) {
      info('agent ' + u.agent.padEnd(7) + ' ' + String(u.endedAt - u.startedAt).padStart(6) + ' ms  ' + (u.provider ?? '-') + ' ' + (u.model ?? '') + (u.fellBack ? ' (fell back)' : ''));
    }
    info('whole pipeline: ' + wall + ' ms');
    const allText = JSON.stringify(res.users.map((u) => u.revisionNote));
    info('does any note name a replacement source for the 85 percent claim? ' + (/carnegie|stanford|harvard/i.test(allText) ? 'yes, read the notes below' : 'no'));
    info('Alice\'s note:\n' + res.users[0].revisionNote.markdown);
    info('first question: ' + res.mcqs[0].question + '\n        options: ' + JSON.stringify(res.mcqs[0].options) + '\n        correct: ' + res.mcqs[0].options[res.mcqs[0].correctIndex]);
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('Check crashed:', err);
  process.exit(1);
});
