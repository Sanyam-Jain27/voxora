export {};
import './safety';
import { aiCfg } from '../../config/ai';
import { checkSynth, insufficientSpeech, mcqGrounded, quoteGrounded, sanitizeSynth } from '../../services/ai/checks';
import { runCoach, runDomain, runSynth } from '../../services/ai/agents';
import { SynthOutput } from '../../services/ai/schemas';
import { PipelineInput } from '../../services/ai/types';
import { ALICE, BOB, CAROL, gdCall, quietPersonCall, shortCall } from './sampleCalls';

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

// A correct answer built by hand, so we can test the checks without any AI.
function makeGoodSynth(input: PipelineInput): SynthOutput {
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

async function main() {
  section('1. The short-call rule');
  check('a normal 3-person call has enough speech', insufficientSpeech(gdCall).insufficient === false);
  const sc = insufficientSpeech(shortCall);
  check('a call with only 4 sentences is "not enough speech"', sc.insufficient === true, String(sc.reason));
  const qp = insufficientSpeech(quietPersonCall);
  check('a call where one person never spoke is "not enough speech"', qp.insufficient === true && String(qp.reason).includes('Carol'), String(qp.reason));
  info('reason shown to users: ' + qp.reason);

  section('2. Quote and question grounding');
  const seg3 = gdCall.segments[3].text;
  check('an exact quote is grounded', quoteGrounded('eighty five percent of job success comes from soft skills', seg3));
  check('a lightly changed quote is still grounded', quoteGrounded('A Harvard study found that 85 percent of job success comes from soft skills', seg3));
  check('an invented quote is not grounded', !quoteGrounded('Nobody needs technical skills in the modern economy at all', seg3));

  section('3. Checking a Synthesizer answer');
  const good = makeGoodSynth(gdCall);
  check('a correct answer has no problems', checkSynth(gdCall, good).length === 0, JSON.stringify(checkSynth(gdCall, good)));

  const missingPerson = { ...good, perUser: good.perUser.slice(0, 2) };
  check('a missing participant is detected', checkSynth(gdCall, missingPerson).some((i) => i.includes('missing participant')));

  const fewShared = { ...good, mcqs: good.mcqs.filter((m, idx) => m.userId !== null || idx > 2) };
  check('the wrong number of shared questions is detected', checkSynth(gdCall, fewShared).some((i) => i.includes('shared questions')));

  const badIndex = { ...good, mcqs: good.mcqs.map((m, idx) => (idx === 0 ? { ...m, groundedSegmentIndex: 99 } : m)) };
  check('a question pointing to a missing segment is detected', checkSynth(gdCall, badIndex).some((i) => i.includes('does not exist')));

  const offTopic = {
    ...good,
    mcqs: good.mcqs.map((m, idx) =>
      idx === 0 ? { ...m, question: 'Which planet is the largest?', explanation: 'Jupiter.', options: ['Jupiter', 'Mars', 'Venus', 'Earth'] } : m
    ),
  };
  check('a question unrelated to its segment is detected', checkSynth(gdCall, offTopic).some((i) => i.includes('does not match')));

  const dupOptions = { ...good, mcqs: good.mcqs.map((m, idx) => (idx === 1 ? { ...m, options: ['Same', 'Same', 'Other', 'Else'] } : m)) };
  check('duplicate options are detected', checkSynth(gdCall, dupOptions).some((i) => i.includes('4 different options')));

  const shortNote = { ...good, perUser: good.perUser.map((u, idx) => (idx === 0 ? { ...u, revisionNote: { ...u.revisionNote, markdown: 'x'.repeat(60) } } : u)) };
  check('a too-short revision note is detected', checkSynth(gdCall, shortNote).some((i) => i.includes('too short')));

  const cleaned = sanitizeSynth(gdCall, badIndex);
  check('clean-up removes only the ungrounded question', cleaned.removedMcqs === 1 && cleaned.synth.mcqs.every((m) => mcqGrounded(m, gdCall)));
  info('counts used: ' + aiCfg.sharedMcqCount + ' shared + ' + aiCfg.personalMcqCount + ' personal per person');

  section('4. The real agents on a 3-person discussion (3 AI calls)');
  const names: Record<string, string> = { [ALICE]: 'Alice', [BOB]: 'Bob', [CAROL]: 'Carol' };

  const coach = await runCoach(gdCall);
  info('Communication Coach answered by ' + coach.meta.provider + ' (' + coach.meta.model + ') in ' + coach.meta.ms + ' ms');
  check('coach: one entry per participant, scores between 0 and 100', coach.data.speakers.length === 3 && coach.data.speakers.every((s) => s.communicationScore >= 0 && s.communicationScore <= 100));
  const shareSum = coach.data.speakers.reduce((a, s) => a + s.participationWeight, 0);
  check('coach: participation shares (counted by code) add up to about 1', Math.abs(shareSum - 1) < 0.05, String(shareSum));
  for (const s of coach.data.speakers) {
    info(names[s.userId] + ': communication ' + s.communicationScore + ' | share ' + s.participationWeight + ' | e.g. "' + s.improvements[0] + '"');
  }

  const domain = await runDomain(gdCall);
  info('Domain Reviewer answered by ' + domain.meta.provider + ' (' + domain.meta.model + ') in ' + domain.meta.ms + ' ms');
  check('domain: one entry per participant, scores between 0 and 100', domain.data.speakers.length === 3 && domain.data.speakers.every((s) => s.domainScore >= 0 && s.domainScore <= 100));
  const quotes = domain.data.speakers.reduce((a, s) => a + s.groundedQuotes.length, 0);
  check('domain: at least some quotes survived the grounding check', quotes >= 3, String(quotes));
  for (const s of domain.data.speakers) info(names[s.userId] + ': content ' + s.domainScore + ' | quotes kept ' + s.groundedQuotes.length);
  info('factual issues reported: ' + JSON.stringify(domain.data.issues.factualErrors));
  const flaggedStat = JSON.stringify(domain.data.issues).toLowerCase().includes('85') || JSON.stringify(domain.data.issues).toLowerCase().includes('eighty');
  info('did the reviewer catch the doubtful "85 percent" statistic? ' + (flaggedStat ? 'yes' : 'no'));

  const synth = await runSynth(gdCall, coach.data, domain.data);
  info('Synthesizer answered by ' + synth.meta.provider + ' (' + synth.meta.model + ') in ' + synth.meta.ms + ' ms');
  check('synthesizer: the answer matches the schema (it was accepted)', synth.data.perUser.length >= 1 && synth.data.mcqs.length >= 1);
  info('problems found by the checks (the Critic loop in Task 8 will retry on these): ' + synth.issues.length);
  for (const i of synth.issues.slice(0, 8)) info('  - ' + i);
  const cleanedReal = sanitizeSynth(gdCall, synth.data);
  check('after clean-up every remaining question is grounded', cleanedReal.synth.mcqs.every((m) => mcqGrounded(m, gdCall)));
  const note = synth.data.perUser[0];
  info('sample revision note for ' + names[note.userId] + ':\n' + note.revisionNote.markdown);
  info('sample question: ' + synth.data.mcqs[0].question + ' -> ' + synth.data.mcqs[0].options[synth.data.mcqs[0].correctIndex]);

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('Check crashed:', err);
  process.exit(1);
});
