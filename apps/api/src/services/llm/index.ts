import { z } from 'zod';
import { env } from '../../config/env';
import { PermanentError, TransientError } from '../../utils/jobErrors';
import {
  callProvider,
  LlmCallError,
  LlmRequest,
  ProviderConfig,
  ProviderName,
  toCallError,
} from './providers';

export type { LlmRequest, ProviderName };

export interface GenerateOptions {
  providers?: ProviderName[];
  overrides?: Partial<Record<ProviderName, { apiKey?: string; model?: string; thinkingLevel?: string }>>;
  timeoutMs?: number;
}

export interface LlmMeta {
  provider: ProviderName;
  model: string;
  fellBack: boolean;
  calls: number;
  ms: number;
  inputTokens?: number;
  outputTokens?: number;
  failures?: string[];
}

function order(): ProviderName[] {
  return env.llm.primary === 'groq' ? ['groq', 'gemini'] : ['gemini', 'groq'];
}

function keyFor(name: ProviderName): string {
  return name === 'gemini' ? env.llm.geminiApiKey : env.llm.groqApiKey;
}

function modelFor(name: ProviderName): string {
  return name === 'gemini' ? env.llm.geminiModel : env.llm.groqModel;
}

// What is set up in .env, in the order we would try them.
export function providerStatus(): { name: ProviderName; model: string; configured: boolean }[] {
  return order().map((name) => ({ name, model: modelFor(name), configured: !!keyFor(name) }));
}

function resolveProviders(opts: GenerateOptions): ProviderConfig[] {
  const wanted = opts.providers ? order().filter((n) => opts.providers!.includes(n)) : order();
  const out: ProviderConfig[] = [];
  for (const name of wanted) {
    const ov = opts.overrides?.[name];
    const apiKey = ov?.apiKey ?? keyFor(name);
    if (!apiKey) continue;
    out.push({
      name,
      apiKey,
      model: ov?.model ?? modelFor(name),
      timeoutMs: opts.timeoutMs ?? env.llm.timeoutMs,
      groqReasoningEffort: env.llm.groqReasoningEffort,
      geminiThinkingLevel: ov?.thinkingLevel ?? env.llm.geminiThinkingLevel,
    });
  }
  return out;
}

function extractJson(text: string): unknown {
  let t = text.trim();
  const fence = t.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) t = fence[1];
  try {
    return JSON.parse(t);
  } catch {}
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a !== -1 && b > a) return JSON.parse(t.slice(a, b + 1));
  throw new Error('no JSON object found in the answer');
}

function tryParse<T>(schema: z.ZodType<T>, text: string): { ok: true; data: T } | { ok: false; issue: string } {
  let json: unknown;
  try {
    json = extractJson(text);
  } catch (err) {
    return { ok: false, issue: (err as Error).message };
  }
  const parsed = schema.safeParse(json);
  if (parsed.success) return { ok: true, data: parsed.data };
  const issue = parsed.error.issues
    .slice(0, 5)
    .map((i) => (i.path.join('.') || 'root') + ': ' + i.message)
    .join('; ');
  return { ok: false, issue };
}

export async function generateJson<T>(
  schema: z.ZodType<T>,
  req: LlmRequest,
  opts: GenerateOptions = {}
): Promise<{ data: T; meta: LlmMeta }> {
  const providers = resolveProviders(opts);
  if (providers.length === 0) {
    throw new PermanentError('no AI provider is configured (set GEMINI_API_KEY and/or GROQ_API_KEY in .env)');
  }

  const failures: LlmCallError[] = [];
  const started = Date.now();
  let totalCalls = 0;

  for (let i = 0; i < providers.length; i++) {
    const p = providers[i];
    let user = req.user;

    for (let round = 1; round <= 2; round++) {
      let raw;
      try {
        raw = await callProvider(p, { ...req, user });
        totalCalls++;
      } catch (err) {
        failures.push(toCallError(p.name, err));
        break;
      }

      const parsed = tryParse(schema, raw.text);
      if (parsed.ok) {
        return {
          data: parsed.data,
          meta: {
            provider: p.name,
            model: p.model,
            fellBack: i > 0,
            calls: totalCalls,
            ms: Date.now() - started,
            inputTokens: raw.inputTokens,
            outputTokens: raw.outputTokens,
            failures: failures.map((f) => f.provider + ': ' + f.message),
          },
        };
      }

      if (round === 2) {
        failures.push(new LlmCallError('transient', p.name, 'the model returned invalid JSON: ' + parsed.issue));
      } else {
        user =
          req.user +
          '\n\nYour previous answer was rejected: ' +
          parsed.issue +
          '\nReturn ONLY the corrected JSON object, with no extra text.';
      }
    }
  }

  const summary = failures.map((f) => f.provider + ': ' + f.message).join(' | ').slice(0, 600);
  const allPermanent = failures.length > 0 && failures.every((f) => f.kind === 'permanent');
  if (allPermanent) throw new PermanentError('AI providers failed: ' + summary);
  throw new TransientError('AI providers failed: ' + summary);
}
