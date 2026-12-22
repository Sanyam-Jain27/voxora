export {};
import { z } from 'zod';
import { generateJson, providerStatus, ProviderName } from '../services/llm';
import { classifyStatus } from '../services/llm/providers';
import { PermanentError, TransientError } from '../utils/jobErrors';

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

const basic = z.object({ answer: z.string().min(1), number: z.number() });
const basicReq = {
  system: 'You reply only with a JSON object and nothing else.',
  user: 'Return a JSON object shaped like {"answer": "<one short friendly sentence>", "number": 42}.',
};

async function main() {
  section('Providers set up in .env');
  const status = providerStatus();
  for (const s of status) info(s.name + ': model ' + s.model + ' -> ' + (s.configured ? 'key found' : 'NO KEY'));
  const configured = status.filter((s) => s.configured);
  if (configured.length === 0) {
    console.log('\nPut at least one key in apps/api/.env first (GEMINI_API_KEY or GROQ_API_KEY).');
    process.exit(1);
  }

  section('1. Which errors are worth retrying');
  check('429 and 5xx are temporary', classifyStatus(429) === 'transient' && classifyStatus(500) === 'transient' && classifyStatus(503) === 'transient');
  check('400, 401, 403 and 404 are permanent', [400, 401, 403, 404].every((s) => classifyStatus(s) === 'permanent'));

  section('2. Each provider answers in valid JSON');
  for (const s of configured) {
    try {
      const r = await generateJson(basic, basicReq, { providers: [s.name as ProviderName] });
      check(
        s.name + ' (' + r.meta.model + ') returns valid JSON that matches the schema',
        r.data.number === 42,
        JSON.stringify(r.data)
      );
      info(s.name + ': ' + r.meta.ms + ' ms, ' + r.meta.calls + ' call(s), tokens in/out ' + r.meta.inputTokens + '/' + r.meta.outputTokens);
    } catch (err) {
      check(s.name + ' answers', false, (err as Error).message);
    }
  }

  section('3. A sample transcript');
  const lines: [string, string][] = [
    ['Alice', 'I think remote work is better because people save commuting time and can focus more.'],
    ['Bob', 'Um, I mostly agree, but, like, some people feel lonely working from home.'],
    ['Alice', 'That is true, but companies can organise regular meetups to solve that.'],
    ['Bob', 'Yes, but meetups cost money, and juniors learn faster when they sit next to seniors.'],
    ['Alice', 'Good point. Mentoring is harder online, though video calls and pair programming help.'],
    ['Bob', 'It helps, but it is not the same. Also, I think, you know, productivity is hard to measure.'],
    ['Alice', 'Studies show output often goes up, so I would say measure results and not hours.'],
    ['Bob', 'Fair. So a hybrid model might be the best of both worlds.'],
  ];
  const transcriptText = lines.map((l, i) => '[' + i + '] ' + l[0] + ': ' + l[1]).join('\n');
  const sample = z.object({
    summary: z.string().min(10),
    speakers: z
      .array(z.object({ name: z.string(), strength: z.string(), improvement: z.string(), quote: z.string() }))
      .min(2),
  });
  try {
    const r = await generateJson(sample, {
      system: 'You are a communication coach. You reply only with a JSON object and nothing else.',
      user:
        'Topic: Remote work is better than office work.\nTranscript (each line starts with its index):\n' +
        transcriptText +
        '\n\nReturn JSON shaped like {"summary": "<2 sentences>", "speakers": [{"name": "<speaker>", "strength": "<one strength>", "improvement": "<one thing to improve>", "quote": "<a short exact quote from that speaker>"}]}. Include every speaker.',
    });
    check('the sample transcript is analysed into the expected structure', r.data.speakers.length >= 2);
    console.log(JSON.stringify(r.data, null, 2));
    const grounded = r.data.speakers.filter((s) => transcriptText.toLowerCase().includes(s.quote.toLowerCase().slice(0, 25)));
    info('quotes found in the transcript: ' + grounded.length + ' of ' + r.data.speakers.length + ' (used by the Critic agent later)');
    info('answered by ' + r.meta.provider + ' (' + r.meta.model + ') in ' + r.meta.ms + ' ms');
  } catch (err) {
    check('the sample transcript is analysed', false, (err as Error).message);
  }

  section('4. Failure rules');
  const first = status[0].name as ProviderName;
  if (configured.length >= 2 && status[0].configured) {
    try {
      const r = await generateJson(basic, basicReq, { overrides: { [first]: { apiKey: 'invalid-key-for-test' } } });
      check('a failing first provider falls back to the second', r.meta.fellBack === true && r.meta.provider !== first, r.meta.provider);
    } catch (err) {
      check('a failing first provider falls back to the second', false, (err as Error).message);
    }
  } else {
    info('fallback test skipped (it needs both keys, with the primary one set)');
  }

  try {
    await generateJson(basic, basicReq, {
      overrides: { gemini: { apiKey: 'invalid-key-for-test' }, groq: { apiKey: 'invalid-key-for-test' } },
    });
    check('two bad keys -> permanent error', false, 'no error thrown');
  } catch (err) {
    check('two bad keys -> permanent error (no retry would help)', err instanceof PermanentError, String((err as Error).message).slice(0, 160));
  }

  try {
    await generateJson(basic, basicReq, { timeoutMs: 1 });
    check('timeouts -> temporary error', false, 'no error thrown');
  } catch (err) {
    check('timeouts -> temporary error (worth retrying later)', err instanceof TransientError, String((err as Error).message).slice(0, 160));
  }

  try {
    await generateJson(basic, basicReq, { overrides: { gemini: { apiKey: '' }, groq: { apiKey: '' } } });
    check('no provider configured -> permanent error', false, 'no error thrown');
  } catch (err) {
    check('no provider configured -> permanent error', err instanceof PermanentError && String((err as Error).message).includes('no AI provider'));
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('Check crashed:', err);
  process.exit(1);
});
