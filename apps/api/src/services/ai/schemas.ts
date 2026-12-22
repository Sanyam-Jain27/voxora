import { z } from 'zod';

const strList = (max: number) => z.array(z.string().min(1)).max(max);

export const coachSchema = z.object({
  speakers: z
    .array(
      z.object({
        userId: z.string(),
        communicationScore: z.number().min(0).max(100),
        strengths: strList(5).min(1),
        improvements: strList(5).min(1),
        segmentRefs: z.array(z.number().int().min(0)).max(10).default([]),
      })
    )
    .min(1),
});
export type CoachOutput = z.infer<typeof coachSchema>;

export const domainSchema = z.object({
  speakers: z
    .array(
      z.object({
        userId: z.string(),
        domainScore: z.number().min(0).max(100),
        groundedQuotes: z
          .array(
            z.object({
              segmentIndex: z.number().int().min(0),
              quote: z.string().min(1),
              note: z.string().min(1),
            })
          )
          .max(5)
          .default([]),
      })
    )
    .min(1),
  issues: z
    .object({
      factualErrors: z.array(z.string()).default([]),
      missedTradeoffs: z.array(z.string()).default([]),
      offTopicDrift: z.array(z.string()).default([]),
    })
    .default({ factualErrors: [], missedTradeoffs: [], offTopicDrift: [] }),
});
export type DomainOutput = z.infer<typeof domainSchema>;

export const mcqSchema = z.object({
  userId: z.string().nullable(),
  question: z.string().min(5),
  options: z.array(z.string().min(1)).length(4),
  correctIndex: z.number().int().min(0).max(3),
  explanation: z.string().min(5),
  groundedSegmentIndex: z.number().int().min(0),
});
export type McqOutput = z.infer<typeof mcqSchema>;

export const synthSchema = z.object({
  roomSummary: z.string().min(10),
  overallFeedback: z.string().min(10),
  perUser: z
    .array(
      z.object({
        userId: z.string(),
        strengths: strList(6).min(1),
        improvements: strList(6).min(1),
        revisionNote: z.object({
          title: z.string().min(3),
          markdown: z.string().min(50),
          keyTakeaways: strList(6).min(1),
        }),
        updatedMemory: z.object({
          recurringWeaknesses: z.array(z.string()).max(8),
          improvedAreas: z.array(z.string()).max(8),
          masteredTopics: z.array(z.string()).max(8),
          recentFocus: z.string(),
        }),
      })
    )
    .min(1),
  mcqs: z.array(mcqSchema).min(1),
});
export type SynthOutput = z.infer<typeof synthSchema>;

export const criticSchema = z.object({
  verdict: z.enum(['pass', 'fail']),
  issues: z
    .array(
      z.object({
        area: z.enum(['mcq', 'feedback', 'notes', 'scores', 'other']),
        detail: z.string().min(1),
      })
    )
    .default([]),
});
export type CriticOutput = z.infer<typeof criticSchema>;
