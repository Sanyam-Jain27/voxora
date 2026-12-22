export type RoomMode = 'ONE_ON_ONE' | 'GD' | 'CUSTOM';
export type CallStatus = 'WAITING' | 'ACTIVE' | 'COMPLETED' | 'ENDED';
export type ReportStatus =
  | 'call_in_progress'
  | 'no_analysis'
  | 'pending'
  | 'processing'
  | 'failed'
  | 'completed'
  | 'insufficient_speech';

export interface User {
  id: string;
  email: string;
  displayName: string;
  eloRating: number;
  totalRatedCalls?: number;
  createdAt?: string;
}

export interface Topic {
  id: string;
  title: string;
  slug: string;
  category: string;
  keywords: string[];
}

export interface TopicMatchResponse {
  input: string;
  normalizedInput: string;
  isExactMatch: boolean;
  matchScore: number;
  matchedTopic: Topic | null;
  alternatives: { title: string; category: string; score: number }[];
}

export interface RoomParticipant {
  userId: string;
  displayName: string;
  eloBefore: number;
  joinedAt: string;
}

export interface Room {
  id: string;
  hostUserId: string;
  mode: RoomMode;
  maxParticipants: number;
  durationMinutes: 10 | 20;
  isRated: boolean;
  topic: string | null;
  matchedTopic: { id: string; title: string; category: string } | null;
  topicMatchScore: number | null;
  isExactTopicMatch: boolean;
  callStatus: CallStatus;
  startedAt: string | null;
  expiresAt: string | null;
  endedAt: string | null;
  createdAt: string;
  participantCount: number;
  participants: RoomParticipant[];
}

export interface MatchStatus {
  status: 'idle' | 'searching' | 'matched' | 'timeout';
  mode?: 'ONE_ON_ONE' | 'GD';
  isRated?: boolean;
  durationMinutes?: 10 | 20;
  waitedSeconds?: number;
  eloWindow?: number | null;
  roomId?: string;
  matchedAt?: string;
}

export interface GroundedQuote {
  segmentIndex: number;
  quote: string;
  note: string;
}

export interface McqItem {
  id: string;
  scope: 'shared' | 'personal';
  question: string;
  options: string[];
  segmentIndex: number | null;
  correctIndex?: number;
  explanation?: string;
}

export interface ReportParticipant {
  userId: string;
  displayName: string;
  overallScore: number | null;
  eloBefore: number;
  eloAfter: number | null;
  eloDelta: number | null;
}

export interface RoomReportResponse {
  status: ReportStatus;
  error?: string | null;
  aiGenerated: boolean;
  notice: string;
  eloApplied?: boolean;
  room: {
    id: string;
    mode: RoomMode;
    isRated: boolean;
    durationMinutes: number;
    topic: string | null;
    matchedTopic: { title: string; category: string } | null;
    callStatus: CallStatus;
    endedAt: string | null;
  };
  report?: {
    summary: string;
    overallFeedback: string;
    insufficientSpeech: boolean;
    generatedBy: { provider: string; model: string };
    generatedAt: string | null;
  };
  you?: {
    communicationScore: number;
    domainScore: number;
    overallScore: number;
    strengths: string[];
    improvements: string[];
    groundedQuotes: GroundedQuote[];
    eloBefore: number;
    eloAfter: number | null;
    eloDelta: number | null;
  } | null;
  participants?: ReportParticipant[];
  mcqs?: McqItem[];
}

export interface LearnerProgress {
  recurringWeaknesses: string[];
  improvedAreas: string[];
  masteredTopics: string[];
  recentFocus: string[];
  updatedAt: string | null;
}

export interface RevisionNote {
  id: string;
  roomId: string;
  title: string;
  markdown: string;
  keyTakeaways: string[];
  createdAt: string;
  room: { mode: RoomMode; isRated: boolean; topic: string | null };
  overallScore: number | null;
}

export interface RevisionNotesResponse {
  aiGenerated: boolean;
  notice: string;
  notes: RevisionNote[];
  nextCursor: string | null;
  progress: LearnerProgress | null;
}

export interface PersonalNote {
  id: string;
  title: string;
  content: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CallHistoryItem {
  roomId: string;
  mode: RoomMode;
  isRated: boolean;
  durationMinutes: number;
  topic: string | null;
  matchedTopic: string | null;
  category: string | null;
  callStatus: CallStatus;
  reportStatus: ReportStatus;
  errorMessage: string | null;
  participantCount: number;
  eloBefore: number;
  eloAfter: number | null;
  eloDelta: number | null;
  communicationScore: number | null;
  domainScore: number | null;
  overallScore: number | null;
  createdAt: string;
  endedAt: string | null;
}

export interface ProgressResponse {
  user: {
    id: string;
    displayName: string;
    eloRating: number;
    totalRatedCalls: number;
    createdAt: string;
  };
  stats: {
    completedCalls: number;
    analyzedCalls: number;
    notesCount: number;
    avgCommunication: number | null;
    avgDomain: number | null;
    avgOverall: number | null;
  };
  trend: {
    roomId: string;
    topic: string;
    mode: RoomMode;
    isRated: boolean;
    date: string;
    eloAfter: number;
    communicationScore: number | null;
    domainScore: number | null;
    overallScore: number | null;
  }[];
  progress: LearnerProgress | null;
}

export interface PipelineOpsResponse {
  counts: Record<string, number>;
  providers: { name: string; model: string; configured: boolean }[];
  kafkaTopics: { finalized: string; dlq: string; groupId: string };
  recentJobs: {
    id: string;
    roomId: string;
    topic: string | null;
    mode: RoomMode | null;
    status: string;
    attempts: number;
    maxAttempts: number;
    lastError: string | null;
    lockedBy: string | null;
    nextRunAt: string | null;
    createdAt: string;
    updatedAt: string;
  }[];
  totals: {
    reports: number;
    insufficientReports: number;
    mcqs: number;
    notes: number;
  };
}

export interface ReadinessResponse {
  status: 'ready' | 'degraded';
  checks: Record<string, boolean>;
}
