import { useMemo, useState } from 'react';
import { CheckCircle2, Eye, EyeOff, RotateCcw, Sparkles, UserCheck, Users, XCircle } from 'lucide-react';
import type { McqItem } from '../types/api';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { cn } from '../lib/cn';

const LETTERS = ['A', 'B', 'C', 'D'];

export function McqQuiz({ mcqs }: { mcqs: McqItem[] }) {
  const [filter, setFilter] = useState<'all' | 'shared' | 'personal'>('all');
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [revealAll, setRevealAll] = useState(false);

  const visible = useMemo(() => {
    if (filter === 'all') return mcqs;
    return mcqs.filter((q) => q.scope === filter);
  }, [mcqs, filter]);

  const sharedCount = mcqs.filter((m) => m.scope === 'shared').length;
  const personalCount = mcqs.filter((m) => m.scope === 'personal').length;

  const answeredCount = visible.filter((q) => answers[q.id] !== undefined).length;
  const correctCount = visible.filter(
    (q) => q.correctIndex !== undefined && answers[q.id] === q.correctIndex
  ).length;

  const resetQuiz = () => {
    setAnswers({});
    setRevealAll(false);
  };

  if (mcqs.length === 0) {
    return (
      <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/40 p-8 text-center text-sm text-zinc-400">
        No quiz questions were generated for this session.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-white/10 bg-zinc-900/80 p-1">
          {[
            { id: 'all' as const, label: `All (${mcqs.length})`, icon: Sparkles },
            { id: 'shared' as const, label: `Shared (${sharedCount})`, icon: Users },
            { id: 'personal' as const, label: `Personal (${personalCount})`, icon: UserCheck },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-all cursor-pointer',
                  active
                    ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                    : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          {answeredCount > 0 && (
            <Badge tone={correctCount === visible.length ? 'emerald' : 'indigo'}>
              Score: <span className="tabular-nums font-semibold">{correctCount}/{answeredCount}</span>
            </Badge>
          )}
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setRevealAll((v) => !v)}
            icon={revealAll ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          >
            {revealAll ? 'Hide Answers' : 'Reveal All'}
          </Button>
          {(answeredCount > 0 || revealAll) && (
            <Button variant="ghost" size="sm" onClick={resetQuiz} icon={<RotateCcw className="h-3.5 w-3.5" />}>
              Reset
            </Button>
          )}
        </div>
      </div>

      {/* Progress bar */}
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
        <div
          className="h-full bg-gradient-to-r from-emerald-500 to-cyan-400 transition-all duration-300"
          style={{ width: `${visible.length ? (answeredCount / visible.length) * 100 : 0}%` }}
        />
      </div>

      <div className="space-y-4">
        {visible.map((mcq, qIndex) => {
          const picked = answers[mcq.id];
          const isAnswered = picked !== undefined;
          const showResult = isAnswered || revealAll;
          const isCorrect = isAnswered && picked === mcq.correctIndex;

          return (
            <div
              key={mcq.id}
              className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-5 transition-colors"
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-white/[0.06] font-mono text-xs text-zinc-300">
                    {qIndex + 1}
                  </span>
                  <Badge tone={mcq.scope === 'personal' ? 'indigo' : 'cyan'}>
                    {mcq.scope === 'personal' ? 'Your English Fix' : 'Shared English Drill'}
                  </Badge>
                  {mcq.segmentIndex !== null && (
                    <span className="font-mono text-[11px] text-zinc-500">
                      seg #{mcq.segmentIndex}
                    </span>
                  )}
                </div>
                {isAnswered && (
                  <span
                    className={cn(
                      'inline-flex items-center gap-1 text-xs font-medium',
                      isCorrect ? 'text-emerald-300' : 'text-rose-300'
                    )}
                  >
                    {isCorrect ? (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5" /> Correct
                      </>
                    ) : (
                      <>
                        <XCircle className="h-3.5 w-3.5" /> Not quite
                      </>
                    )}
                  </span>
                )}
              </div>

              <p className="mb-4 text-[15px] font-medium leading-snug text-zinc-100">
                {mcq.question}
              </p>

              <div className="grid gap-2.5 sm:grid-cols-2">
                {mcq.options.map((opt, optIdx) => {
                  const selected = picked === optIdx;
                  const correct = mcq.correctIndex === optIdx;
                  let style =
                    'border-white/[0.08] bg-white/[0.02] text-zinc-300 hover:border-white/20 hover:bg-white/[0.05]';
                  if (showResult && correct) {
                    style = 'border-emerald-500/50 bg-emerald-500/12 text-emerald-100';
                  } else if (showResult && selected && !correct) {
                    style = 'border-rose-500/50 bg-rose-500/12 text-rose-100';
                  } else if (!showResult && selected) {
                    style = 'border-indigo-500/50 bg-indigo-500/12 text-indigo-100';
                  }

                  return (
                    <button
                      key={optIdx}
                      type="button"
                      onClick={() => {
                        if (!isAnswered) setAnswers((prev) => ({ ...prev, [mcq.id]: optIdx }));
                      }}
                      className={cn(
                        'flex items-start gap-3 rounded-xl border p-3 text-left text-sm transition-all cursor-pointer',
                        style,
                        isAnswered && 'cursor-default'
                      )}
                    >
                      <span
                        className={cn(
                          'mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md font-mono text-[11px] font-semibold',
                          showResult && correct
                            ? 'bg-emerald-500/30 text-emerald-200'
                            : showResult && selected && !correct
                              ? 'bg-rose-500/30 text-rose-200'
                              : 'bg-white/[0.08] text-zinc-300'
                        )}
                      >
                        {LETTERS[optIdx] ?? optIdx + 1}
                      </span>
                      <span className="leading-snug">{opt}</span>
                    </button>
                  );
                })}
              </div>

              {showResult && mcq.explanation && (
                <div className="mt-4 rounded-xl border border-white/[0.06] bg-zinc-950/60 p-3.5 text-xs leading-relaxed text-zinc-300">
                  <span className="font-semibold text-emerald-300">Explanation: </span>
                  {mcq.explanation}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
