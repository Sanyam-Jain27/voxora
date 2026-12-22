import { z } from 'zod';
import { getText } from './storage';
import { TransientError, PermanentError } from '../utils/jobErrors';
import { analyzeCall } from './ai/pipeline';
import { buildPipelineInput } from './ai/input';
import { persistAnalysis } from './ai/persist';

export { TransientError, PermanentError };

export interface ProcessInput {
  roomId: string;
  transcriptKey: string;
  attempt: number;
  maxAttempts: number;
}

const transcriptSchema = z
  .object({
    schemaVersion: z.literal(1),
    roomId: z.string(),
    mode: z.string(),
    isRated: z.boolean(),
    durationMinutes: z.number(),
    topic: z.string().nullable(),
    matchedTopic: z.object({ title: z.string(), category: z.string() }).passthrough().nullable().optional(),
    participants: z.array(z.object({ userId: z.string(), displayName: z.string() }).passthrough()),
    segments: z.array(
      z
        .object({
          userId: z.string(),
          displayName: z.string(),
          text: z.string(),
          timestamp: z.string(),
          isFinal: z.boolean(),
        })
        .passthrough()
    ),
  })
  .passthrough();

export type Transcript = z.infer<typeof transcriptSchema>;

export async function loadTranscript(key: string): Promise<Transcript> {
  let text: string;
  try {
    text = await getText(key);
  } catch (err: any) {
    if (err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404) {
      throw new PermanentError('transcript file not found in storage');
    }
    throw new TransientError('could not read the transcript from storage: ' + (err?.message || err));
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new PermanentError('transcript is not valid JSON');
  }
  const parsed = transcriptSchema.safeParse(json);
  if (!parsed.success) throw new PermanentError('transcript has an unexpected shape');
  return parsed.data;
}

export async function processRoom(input: ProcessInput): Promise<void> {
  const transcript = await loadTranscript(input.transcriptKey);

  // Failure simulations for tests. They only work when the worker is started with AI_TEST_HOOKS=1.
  if (process.env.AI_TEST_HOOKS === '1') {
    const topic = transcript.topic ?? '';
    if (topic.startsWith('__FAIL_PERMANENT__')) throw new PermanentError('simulated permanent failure');
    if (topic.startsWith('__FAIL_ALWAYS__')) throw new TransientError('simulated provider outage');
    if (topic.startsWith('__FAIL_ONCE__') && input.attempt < 2) throw new TransientError('simulated temporary error');
    if (topic.startsWith('__SLOW__')) await new Promise((resolve) => setTimeout(resolve, 4000));
  }

  const pipelineInput = await buildPipelineInput(input.roomId, transcript);
  const outcome = await analyzeCall(pipelineInput);
  const save = await persistAnalysis(input.roomId, outcome);

  if (!save.applied) {
    const reason = save.skippedReason ?? '';
    // Someone else already finished this job: nothing left to do.
    if (reason.includes('COMPLETED') || reason.includes('report already exists')) return;
    throw new TransientError('could not save the analysis: ' + reason);
  }

  const elo = save.elo.length > 0 ? ', ELO ' + save.elo.map((e) => e.before + '->' + e.after).join(' ') : '';
  console.log('Worker: saved the analysis for room ' + input.roomId + ' (' + outcome.kind + ')' + elo);
}
