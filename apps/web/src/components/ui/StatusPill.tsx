import { Badge } from './Badge';
import type { ReportStatus } from '../../types/api';

const MAP: Record<string, { label: string; tone: 'neutral' | 'emerald' | 'amber' | 'rose' | 'indigo' | 'cyan'; dot?: string }> = {
  completed: { label: 'Analyzed', tone: 'emerald', dot: 'bg-emerald-400' },
  COMPLETED: { label: 'Completed', tone: 'emerald', dot: 'bg-emerald-400' },
  processing: { label: 'AI Analyzing', tone: 'indigo', dot: 'bg-indigo-400 animate-pulse' },
  PROCESSING: { label: 'Processing', tone: 'indigo', dot: 'bg-indigo-400 animate-pulse' },
  pending: { label: 'Queued', tone: 'amber', dot: 'bg-amber-400 animate-pulse' },
  PENDING: { label: 'Pending', tone: 'amber', dot: 'bg-amber-400' },
  PUBLISHED: { label: 'Published', tone: 'cyan', dot: 'bg-cyan-400 animate-pulse' },
  failed: { label: 'Failed', tone: 'rose', dot: 'bg-rose-400' },
  FAILED: { label: 'Failed', tone: 'rose', dot: 'bg-rose-400' },
  DEAD: { label: 'Dead (DLQ)', tone: 'rose', dot: 'bg-rose-400' },
  insufficient_speech: { label: 'Low Speech', tone: 'neutral', dot: 'bg-zinc-400' },
  call_in_progress: { label: 'Live', tone: 'cyan', dot: 'bg-cyan-400 animate-pulse' },
  ACTIVE: { label: 'Live', tone: 'cyan', dot: 'bg-cyan-400 animate-pulse' },
  WAITING: { label: 'Waiting', tone: 'amber', dot: 'bg-amber-400' },
  no_analysis: { label: 'Cancelled', tone: 'neutral' },
  ENDED: { label: 'Ended', tone: 'neutral' },
};

export function StatusPill({ status }: { status: ReportStatus | string }) {
  const cfg = MAP[status] ?? { label: status, tone: 'neutral' as const };
  return (
    <Badge tone={cfg.tone}>
      {cfg.dot && <span className={`h-1.5 w-1.5 rounded-full ${cfg.dot}`} />}
      {cfg.label}
    </Badge>
  );
}
