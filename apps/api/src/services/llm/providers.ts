export type ProviderName = 'gemini' | 'groq';

export interface LlmRequest {
  system: string;
  user: string;
  temperature?: number;
  maxOutputTokens?: number;
}

export interface LlmRaw {
  text: string;
  inputTokens?: number;
  outputTokens?: number;
}

export interface ProviderConfig {
  name: ProviderName;
  apiKey: string;
  model: string;
  timeoutMs: number;
  groqReasoningEffort: string;
  geminiThinkingLevel: string;
}

export class LlmCallError extends Error {
  kind: 'transient' | 'permanent';
  provider: ProviderName;
  status?: number;

  constructor(kind: 'transient' | 'permanent', provider: ProviderName, message: string, status?: number) {
    super(message);
    this.kind = kind;
    this.provider = provider;
    this.status = status;
  }
}

// Which HTTP answers are worth trying again later?
export function classifyStatus(status: number): 'transient' | 'permanent' {
  if (status === 408 || status === 409 || status === 425 || status === 429 || status >= 500) return 'transient';
  return 'permanent';
}

async function readBody(res: Response): Promise<any> {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 300) };
  }
}

function failFromResponse(provider: ProviderName, res: Response, body: any): LlmCallError {
  const msg = body?.error?.message || body?.raw || res.statusText || 'request failed';
  return new LlmCallError(classifyStatus(res.status), provider, 'HTTP ' + res.status + ': ' + String(msg).slice(0, 250), res.status);
}

export function toCallError(provider: ProviderName, err: unknown): LlmCallError {
  if (err instanceof LlmCallError) return err;
  const e = err as any;
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
    return new LlmCallError('transient', provider, 'request timed out');
  }
  return new LlmCallError('transient', provider, 'network error: ' + String(e?.message || e).slice(0, 200));
}

async function callGemini(cfg: ProviderConfig, req: LlmRequest): Promise<LlmRaw> {
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(cfg.model) + ':generateContent';
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cfg.apiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: req.system }] },
      contents: [{ role: 'user', parts: [{ text: req.user }] }],
      generationConfig: {
        temperature: req.temperature ?? 0.3,
        maxOutputTokens: req.maxOutputTokens ?? 8192,
        responseMimeType: 'application/json',
        ...(cfg.geminiThinkingLevel ? { thinkingConfig: { thinkingLevel: cfg.geminiThinkingLevel } } : {}),
      },
    }),
    signal: AbortSignal.timeout(cfg.timeoutMs),
  });
  const body = await readBody(res);
  if (!res.ok) throw failFromResponse('gemini', res, body);

  if (body?.promptFeedback?.blockReason) {
    throw new LlmCallError('permanent', 'gemini', 'prompt was blocked: ' + body.promptFeedback.blockReason);
  }
  const cand = body?.candidates?.[0];
  const text = ((cand?.content?.parts ?? []) as any[]).map((p) => p?.text ?? '').join('');
  if (cand?.finishReason === 'MAX_TOKENS') {
    throw new LlmCallError('transient', 'gemini', 'the answer was cut off (MAX_TOKENS)');
  }
  if (!text) {
    throw new LlmCallError('permanent', 'gemini', 'no text returned (finishReason=' + (cand?.finishReason ?? 'none') + ')');
  }
  return {
    text,
    inputTokens: body?.usageMetadata?.promptTokenCount,
    outputTokens: body?.usageMetadata?.candidatesTokenCount,
  };
}

async function callGroq(cfg: ProviderConfig, req: LlmRequest): Promise<LlmRaw> {
  const payload: Record<string, unknown> = {
    model: cfg.model,
    messages: [
      { role: 'system', content: req.system },
      { role: 'user', content: req.user },
    ],
    temperature: req.temperature ?? 0.3,
    max_completion_tokens: req.maxOutputTokens ?? 8192,
    response_format: { type: 'json_object' },
  };
  if (cfg.groqReasoningEffort && cfg.model.includes('gpt-oss')) {
    payload.reasoning_effort = cfg.groqReasoningEffort;
  }
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.apiKey },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(cfg.timeoutMs),
  });
  const body = await readBody(res);
  if (!res.ok) throw failFromResponse('groq', res, body);

  const choice = body?.choices?.[0];
  if (choice?.finish_reason === 'length') {
    throw new LlmCallError('transient', 'groq', 'the answer was cut off (length)');
  }
  const text = choice?.message?.content;
  if (!text) throw new LlmCallError('permanent', 'groq', 'no text returned');
  return {
    text,
    inputTokens: body?.usage?.prompt_tokens,
    outputTokens: body?.usage?.completion_tokens,
  };
}

export async function callProvider(cfg: ProviderConfig, req: LlmRequest): Promise<LlmRaw> {
  try {
    return cfg.name === 'gemini' ? await callGemini(cfg, req) : await callGroq(cfg, req);
  } catch (err) {
    throw toCallError(cfg.name, err);
  }
}
