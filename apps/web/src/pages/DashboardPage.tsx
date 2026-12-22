import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Activity,
  ArrowRight,
  BookOpen,
  BrainCircuit,
  Clock,
  Flame,
  PlusSquare,
  Sparkles,
  Swords,
  Trophy,
  Users,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { aiApi } from '../lib/api';
import { eloTier, formatRelativeTime, modeLabel } from '../lib/format';
import type { CallHistoryItem, ProgressResponse } from '../types/api';
import { Card, CardBody, CardHeader } from '../components/ui/Card';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { StatusPill } from '../components/ui/StatusPill';

export function DashboardPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [calls, setCalls] = useState<CallHistoryItem[]>([]);
  const [progress, setProgress] = useState<ProgressResponse | null>(null);
  const [aiOnline, setAiOnline] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      const [histRes, progRes] = await Promise.allSettled([
        aiApi.get<{ calls: CallHistoryItem[] }>('/api/me/history?limit=6'),
        aiApi.get<ProgressResponse>('/api/me/progress'),
      ]);
      if (!active) return;
      if (histRes.status === 'fulfilled') {
        setCalls(histRes.value.calls);
        setAiOnline(true);
      } else {
        setAiOnline(false);
      }
      if (progRes.status === 'fulfilled') {
        setProgress(progRes.value);
        setAiOnline(true);
      }
      setLoading(false);
    }
    void load();
    return () => {
      active = false;
    };
  }, []);

  const elo = progress?.user.eloRating ?? user?.eloRating ?? 1200;
  const tier = eloTier(elo);
  const stats = progress?.stats;
  const memory = progress?.progress;

  return (
    <div className="space-y-6">
      {/* Header Hero */}
      <div className="rounded-2xl border border-white/[0.08] bg-zinc-900 p-6 sm:p-7">
        <div className="flex flex-col gap-6 md:flex-row md:items-center md:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2 mb-3">
              <Badge tone="emerald">
                <Trophy className="h-3 w-3" /> {tier.name} Tier
              </Badge>
              {aiOnline === false && (
                <Badge tone="amber">AI API (:8000) offline</Badge>
              )}
              {aiOnline === true && (
                <Badge tone="cyan">
                  <span className="h-1.5 w-1.5 rounded-full bg-cyan-400" /> FastAPI AI Ready
                </Badge>
              )}
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-zinc-50">
              Welcome back, {user?.displayName}
            </h1>
            <p className="mt-1.5 max-w-xl text-sm text-zinc-400">
              Jump into a rated debate, spin up a custom room, or review AI-generated revision
              notes and MCQs from your latest sessions.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button size="lg" onClick={() => navigate('/match')} icon={<Swords className="h-4 w-4" />}>
              Find Match
            </Button>
            <Button
              size="lg"
              variant="secondary"
              onClick={() => navigate('/rooms/new')}
              icon={<PlusSquare className="h-4 w-4" />}
            >
              Create Room
            </Button>
          </div>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          {
            label: 'Current ELO',
            value: elo,
            sub: `${tier.name} · K=24`,
            icon: Trophy,
            accent: 'text-amber-300',
          },
          {
            label: 'Rated Calls',
            value: progress?.user.totalRatedCalls ?? user?.totalRatedCalls ?? 0,
            sub: `${stats?.completedCalls ?? 0} completed total`,
            icon: Flame,
            accent: 'text-emerald-400',
          },
          {
            label: 'Avg AI Score',
            value: stats?.avgOverall !== null && stats?.avgOverall !== undefined ? stats.avgOverall : '—',
            sub:
              stats?.avgCommunication != null && stats?.avgDomain != null
                ? `Comm ${stats.avgCommunication} · Domain ${stats.avgDomain}`
                : 'Complete a call',
            icon: BrainCircuit,
            accent: 'text-indigo-300',
          },
          {
            label: 'Revision Notes',
            value: stats?.notesCount ?? 0,
            sub: 'Saved in Postgres',
            icon: BookOpen,
            accent: 'text-cyan-300',
          },
        ].map((kpi) => {
          const Icon = kpi.icon;
          return (
            <Card key={kpi.label} className="p-5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-zinc-400">{kpi.label}</span>
                <Icon className={`h-4 w-4 ${kpi.accent}`} />
              </div>
              <div className="mt-2.5 text-3xl font-bold tracking-tight text-zinc-50 tabular-nums">
                {kpi.value}
              </div>
              <div className="mt-1 text-xs text-zinc-500">{kpi.sub}</div>
            </Card>
          );
        })}
      </div>

      {/* Quick Action Cards */}
      <div className="grid md:grid-cols-3 gap-4">
        {[
          {
            to: '/match',
            icon: Swords,
            title: 'Random Matchmaking',
            desc: 'Redis-backed queue matching mode, duration, topic & expanding ELO window.',
            badge: 'Live Queue',
            tone: 'emerald' as const,
          },
          {
            to: '/notes',
            icon: BookOpen,
            title: 'Revision Library',
            desc: 'Browse AI-crafted Markdown notes, key takeaways & longitudinal memory.',
            badge: 'Part 2 AI',
            tone: 'indigo' as const,
          },
          {
            to: '/ops',
            icon: Activity,
            title: 'Pipeline Monitor',
            desc: 'Inspect transactional outbox depth, Kafka worker retries & LLM fallback.',
            badge: 'Observability',
            tone: 'cyan' as const,
          },
        ].map((item) => {
          const Icon = item.icon;
          return (
            <Link
              key={item.to}
              to={item.to}
              className="group rounded-2xl border border-white/[0.08] bg-zinc-900/55 p-5 transition-all hover:border-emerald-500/35 hover:bg-zinc-900/80"
            >
              <div className="flex items-center justify-between mb-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/[0.05] text-zinc-200 group-hover:bg-emerald-500/15 group-hover:text-emerald-300 transition-colors">
                  <Icon className="h-5 w-5" />
                </div>
                <Badge tone={item.tone}>{item.badge}</Badge>
              </div>
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-zinc-100">{item.title}</h3>
                <ArrowRight className="h-4 w-4 text-zinc-600 group-hover:text-emerald-400 group-hover:translate-x-0.5 transition-all" />
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">{item.desc}</p>
            </Link>
          );
        })}
      </div>

      {/* Main grid: Recent Sessions + AI Memory */}
      <div className="grid lg:grid-cols-3 gap-6">
        <Card className="lg:col-span-2">
          <CardHeader className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-zinc-100">Recent Sessions</h2>
              <p className="text-xs text-zinc-500">Live calls, pending AI jobs, and completed reports</p>
            </div>
            <Link to="/profile" className="text-xs font-medium text-emerald-400 hover:text-emerald-300">
              View all →
            </Link>
          </CardHeader>
          <CardBody>
            {loading ? (
              <div className="space-y-2.5">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="h-14 animate-pulse rounded-xl bg-white/[0.04]" />
                ))}
              </div>
            ) : calls.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/10 p-8 text-center">
                <Sparkles className="mx-auto h-6 w-6 text-zinc-500 mb-2" />
                <p className="text-sm font-medium text-zinc-300">No sessions yet</p>
                <p className="mt-1 text-xs text-zinc-500">
                  Start a matchmaking session or create a room to see AI feedback here.
                </p>
                <Button size="sm" className="mt-4" onClick={() => navigate('/rooms/new')}>
                  Create your first room
                </Button>
              </div>
            ) : (
              <div className="space-y-2">
                {calls.map((c) => {
                  const target =
                    c.callStatus === 'WAITING' || c.callStatus === 'ACTIVE'
                      ? `/rooms/${c.roomId}`
                      : `/rooms/${c.roomId}/report`;
                  return (
                    <Link
                      key={c.roomId}
                      to={target}
                      className="flex items-center justify-between gap-4 rounded-xl border border-white/[0.06] bg-white/[0.02] px-4 py-3 hover:border-white/15 hover:bg-white/[0.04] transition-all"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-sm font-medium text-zinc-100">
                            {c.topic || c.matchedTopic || 'Untitled Discussion'}
                          </span>
                          <Badge tone={c.isRated ? 'amber' : 'neutral'}>
                            {c.isRated ? 'Rated' : 'Casual'}
                          </Badge>
                        </div>
                        <div className="mt-1 flex items-center gap-3 text-[11px] text-zinc-500">
                          <span className="inline-flex items-center gap-1">
                            <Users className="h-3 w-3" /> {modeLabel(c.mode)}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <Clock className="h-3 w-3" /> {c.durationMinutes}m
                          </span>
                          <span>{formatRelativeTime(c.endedAt || c.createdAt)}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        {c.overallScore !== null && (
                          <div className="text-right">
                            <div className="font-mono text-sm font-semibold text-zinc-100 tabular-nums">
                              {c.overallScore}
                            </div>
                            <div className="text-[10px] text-zinc-500">score</div>
                          </div>
                        )}
                        {c.eloDelta !== null && c.isRated && (
                          <span
                            className={`font-mono text-xs font-semibold tabular-nums ${
                              c.eloDelta > 0
                                ? 'text-emerald-400'
                                : c.eloDelta < 0
                                  ? 'text-rose-400'
                                  : 'text-zinc-500'
                            }`}
                          >
                            {c.eloDelta > 0 ? `+${c.eloDelta}` : c.eloDelta}
                          </span>
                        )}
                        <StatusPill status={c.reportStatus} />
                      </div>
                    </Link>
                  );
                })}
              </div>
            )}
          </CardBody>
        </Card>

        {/* Learner AI Memory snapshot */}
        <Card>
          <CardHeader>
            <h2 className="text-base font-semibold text-zinc-100">AI Learner Memory</h2>
            <p className="text-xs text-zinc-500">Carried forward into every LangGraph review</p>
          </CardHeader>
          <CardBody className="space-y-4">
            {!memory ? (
              <div className="rounded-xl border border-dashed border-white/10 p-6 text-center text-xs text-zinc-500">
                Complete your first analyzed call and your recurring patterns, improved areas, and
                next focus will appear here.
              </div>
            ) : (
              <>
                {memory.recentFocus.length > 0 && (
                  <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/[0.06] p-3">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-emerald-300">
                      Current Focus
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-zinc-200">
                      {memory.recentFocus[0]}
                    </p>
                  </div>
                )}

                <div>
                  <div className="mb-1.5 text-[11px] font-medium text-amber-300">
                    Areas to Watch ({memory.recurringWeaknesses.length})
                  </div>
                  {memory.recurringWeaknesses.length === 0 ? (
                    <p className="text-xs text-zinc-500">No recurring weaknesses flagged.</p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {memory.recurringWeaknesses.slice(0, 4).map((w, i) => (
                        <Badge key={i} tone="amber">
                          {w}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <div className="mb-1.5 text-[11px] font-medium text-emerald-300">
                    Improved Areas ({memory.improvedAreas.length})
                  </div>
                  {memory.improvedAreas.length === 0 ? (
                    <p className="text-xs text-zinc-500">Keep practicing to unlock trends.</p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {memory.improvedAreas.slice(0, 4).map((w, i) => (
                        <Badge key={i} tone="emerald">
                          {w}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
