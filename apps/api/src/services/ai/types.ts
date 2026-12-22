export interface Participant {
  userId: string;
  displayName: string;
}

export interface Segment {
  userId: string;
  displayName: string;
  text: string;
  timestamp: string;
  isFinal: boolean;
}

export interface MemoryProfile {
  recurringWeaknesses: string[];
  improvedAreas: string[];
  masteredTopics: string[];
  recentFocus: string[];
}

export const emptyMemory = (): MemoryProfile => ({
  recurringWeaknesses: [],
  improvedAreas: [],
  masteredTopics: [],
  recentFocus: [],
});

export interface PipelineInput {
  roomId: string;
  mode: string;
  isRated: boolean;
  durationMinutes: number;
  topic: string | null;
  matchedTopic: { title: string; category: string } | null;
  participants: Participant[];
  segments: Segment[];
  memories: Record<string, MemoryProfile>;
}
