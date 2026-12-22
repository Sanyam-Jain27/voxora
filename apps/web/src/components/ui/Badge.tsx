import { type ReactNode } from 'react';
import { cn } from '../../lib/cn';

type Tone = 'neutral' | 'emerald' | 'amber' | 'rose' | 'indigo' | 'cyan';

const tones: Record<Tone, string> = {
  neutral: 'bg-white/[0.06] text-zinc-300 border-white/10',
  emerald: 'bg-emerald-500/12 text-emerald-300 border-emerald-500/25',
  amber: 'bg-amber-500/12 text-amber-300 border-amber-500/25',
  rose: 'bg-rose-500/12 text-rose-300 border-rose-500/25',
  indigo: 'bg-indigo-500/12 text-indigo-300 border-indigo-500/25',
  cyan: 'bg-cyan-500/12 text-cyan-300 border-cyan-500/25',
};

export function Badge({
  tone = 'neutral',
  className,
  children,
}: {
  tone?: Tone;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium tracking-wide',
        tones[tone],
        className
      )}
    >
      {children}
    </span>
  );
}
