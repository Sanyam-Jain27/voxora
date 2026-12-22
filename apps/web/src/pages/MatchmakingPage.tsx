import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  Clock,
  Radar,
  Shield,
  Sparkles,
  Swords,
  Users,
  X,
} from 'lucide-react';
import { ApiError, coreApi } from '../lib/api';
import { formatCountdown } from '../lib/format';
import type { MatchStatus, Topic, TopicMatchResponse } from '../types/api';
import { Card, CardBody, CardHeader } from '../components/ui/Card';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { cn } from '../lib/cn';

export function MatchmakingPage() {
  const navigate = useNavigate();
  const [mode, setMode] = useState<'ONE_ON_ONE' | 'GD'>('ONE_ON_ONE');
  const [duration, setDuration] = useState<10 | 20>(10);
  const [isRated, setIsRated] = useState(true);
  const [topicInput, setTopicInput] = useState('');
  const [topics, setTopics] = useState<Topic[]>([]);
  const [matchPreview, setMatchPreview] = useState<TopicMatchResponse | null>(null);

  const [status, setStatus] = useState<MatchStatus>({ status: 'idle' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    coreApi
      .get<{ topics: Topic[] }>('/api/topics', false)
      .then((res) => setTopics(res.topics))
      .catch(() => {});

    coreApi
      .get<MatchStatus>('/api/rooms/match/status')
      .then(async (st) => {
        if (st.status === 'matched' && st.roomId) {
          try {
            const roomRes = await coreApi.get<{ room: { callStatus: string } }>(
              `/api/rooms/${st.roomId}`
            );
            if (
              roomRes.room.callStatus === 'WAITING' ||
              roomRes.room.callStatus === 'ACTIVE'
            ) {
              setStatus(st);
              navigate(`/rooms/${st.roomId}`);
              return;
            }
          } catch {
            // stale room — ignore and stay on matchmaking page
          }
          setStatus({ status: 'idle' });
          return;
        }
        setStatus(st);
      })
      .catch(() => {});
  }, [navigate]);

  // Poll queue status every 2 seconds while searching
  useEffect(() => {
    if (status.status !== 'searching') return;
    const timer = setInterval(async () => {
      try {
        const next = await coreApi.get<MatchStatus>('/api/rooms/match/status');
        setStatus(next);
        if (next.status === 'matched' && next.roomId) {
          navigate(`/rooms/${next.roomId}`);
        }
      } catch {
        // keep polling softly
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [status.status, navigate]);

  const checkTopicMatch = async () => {
    if (topicInput.trim().length < 3) return;
    try {
      const res = await coreApi.post<TopicMatchResponse>('/api/topics/match', {
        topic: topicInput.trim(),
      });
      setMatchPreview(res);
    } catch {
      setMatchPreview(null);
    }
  };

  const handleStart = async () => {
    setError(null);
    setBusy(true);
    try {
      const res = await coreApi.post<MatchStatus>('/api/rooms/match', {
        mode,
        isRated,
        durationMinutes: duration,
        topic: topicInput.trim().length >= 3 ? topicInput.trim() : undefined,
      });
      setStatus(res);
      if (res.status === 'matched' && res.roomId) navigate(`/rooms/${res.roomId}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not enter matchmaking queue.');
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    setError(null);
    setBusy(true);
    try {
      await coreApi.del('/api/rooms/match');
      setStatus({ status: 'idle' });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not cancel search.');
    } finally {
      setBusy(false);
    }
  };

  const windowPct = Math.min(100, ((status.eloWindow ?? 150) / 800) * 100);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-zinc-50">Matchmaking Arena</h1>
        <p className="mt-1 text-sm text-zinc-400">
          Redis sorted-set queue matching mode, duration, topic, and an expanding ELO band.
        </p>
      </div>

      {error && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">
          <AlertCircle className="h-4 w-4 mt-0.5 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {status.status === 'searching' ? (
        <Card className="p-8 sm:p-12 text-center relative overflow-hidden">
          <div className="relative mx-auto mb-8 flex h-36 w-36 items-center justify-center">
            <span className="absolute inset-0 rounded-full border border-emerald-400/40 animate-pulse-ring" />
            <span
              className="absolute inset-3 rounded-full border border-cyan-400/30 animate-pulse-ring"
              style={{ animationDelay: '0.7s' }}
            />
            <div className="relative flex h-20 w-20 items-center justify-center rounded-full bg-gradient-to-br from-emerald-500/25 to-cyan-500/25 border border-emerald-400/40 shadow-[0_0_40px_-8px_rgba(16,185,129,0.65)]">
              <Radar className="h-9 w-9 text-emerald-300 animate-spin" style={{ animationDuration: '5s' }} />
            </div>
          </div>

          <h2 className="text-xl font-semibold text-zinc-50">Searching for opponents…</h2>
          <p className="mt-1 text-sm text-zinc-400">
            {status.mode === 'ONE_ON_ONE' ? '1-on-1 Debate' : 'Group Discussion'} ·{' '}
            {status.durationMinutes} min · {status.isRated ? 'Rated' : 'Casual'}
          </p>

          <div className="mx-auto mt-8 max-w-md space-y-4">
            <div className="flex items-center justify-between text-sm">
              <span className="text-zinc-400">Time in queue</span>
              <span className="font-mono font-semibold text-zinc-100 tabular-nums">
                {formatCountdown(status.waitedSeconds ?? 0)}
              </span>
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between text-xs">
                <span className="text-zinc-400">ELO Search Window</span>
                <span className="font-mono font-semibold text-emerald-300 tabular-nums">
                  {status.eloWindow ? `±${status.eloWindow} ELO` : 'Any ELO'}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-white/[0.06]">
                <div
                  className="h-full bg-gradient-to-r from-emerald-500 to-cyan-400 transition-all duration-500"
                  style={{ width: `${windowPct}%` }}
                />
              </div>
              <p className="mt-1.5 text-[11px] text-zinc-500">
                Starts at ±150 ELO, holds 15s, then widens by +50 every 5s up to ±800.
              </p>
            </div>
          </div>

          <Button
            variant="danger"
            size="lg"
            loading={busy}
            onClick={handleCancel}
            className="mt-8"
            icon={<X className="h-4 w-4" />}
          >
            Cancel Search
          </Button>
        </Card>
      ) : (
        <div className="grid lg:grid-cols-3 gap-6">
          <Card className="lg:col-span-2">
            <CardHeader>
              <h2 className="text-base font-semibold text-zinc-100">Queue Preferences</h2>
              <p className="text-xs text-zinc-500">
                Match with speakers in the same mode, duration, and rating pool
              </p>
            </CardHeader>
            <CardBody className="space-y-6">
              {/* Mode selector */}
              <div>
                <label className="mb-2 block text-xs font-medium text-zinc-300">Format</label>
                <div className="grid sm:grid-cols-2 gap-3">
                  {[
                    {
                      id: 'ONE_ON_ONE' as const,
                      title: '1-on-1 Debate',
                      desc: 'Direct head-to-head argument with 2 speakers.',
                      icon: Swords,
                    },
                    {
                      id: 'GD' as const,
                      title: 'Group Discussion',
                      desc: 'Structured roundtable for 3 to 4 participants.',
                      icon: Users,
                    },
                  ].map((opt) => {
                    const Icon = opt.icon;
                    const active = mode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setMode(opt.id)}
                        className={cn(
                          'rounded-2xl border p-4 text-left transition-all cursor-pointer',
                          active
                            ? 'border-emerald-500/50 bg-emerald-500/10 shadow-[0_0_24px_-12px_rgba(16,185,129,0.5)]'
                            : 'border-white/[0.08] bg-white/[0.02] hover:border-white/20'
                        )}
                      >
                        <Icon
                          className={cn(
                            'h-5 w-5 mb-2',
                            active ? 'text-emerald-300' : 'text-zinc-400'
                          )}
                        />
                        <div className="text-sm font-semibold text-zinc-100">{opt.title}</div>
                        <p className="mt-0.5 text-xs text-zinc-400">{opt.desc}</p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Duration & Rated */}
              <div className="grid sm:grid-cols-2 gap-4">
                <div>
                  <label className="mb-2 block text-xs font-medium text-zinc-300">Duration</label>
                  <div className="flex gap-2">
                    {([10, 20] as const).map((min) => (
                      <button
                        key={min}
                        type="button"
                        onClick={() => setDuration(min)}
                        className={cn(
                          'flex flex-1 items-center justify-center gap-1.5 rounded-xl border py-2.5 text-sm font-medium transition-all cursor-pointer',
                          duration === min
                            ? 'border-emerald-500/50 bg-emerald-500/12 text-emerald-300'
                            : 'border-white/10 bg-white/[0.02] text-zinc-400 hover:text-zinc-200'
                        )}
                      >
                        <Clock className="h-3.5 w-3.5" /> {min} min
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="mb-2 block text-xs font-medium text-zinc-300">Match Type</label>
                  <div className="flex gap-2">
                    {[
                      { val: true, label: 'Rated (ELO)' },
                      { val: false, label: 'Casual' },
                    ].map((r) => (
                      <button
                        key={String(r.val)}
                        type="button"
                        onClick={() => setIsRated(r.val)}
                        className={cn(
                          'flex flex-1 items-center justify-center gap-1.5 rounded-xl border py-2.5 text-sm font-medium transition-all cursor-pointer',
                          isRated === r.val
                            ? r.val
                              ? 'border-amber-500/50 bg-amber-500/12 text-amber-200'
                              : 'border-cyan-500/50 bg-cyan-500/12 text-cyan-200'
                            : 'border-white/10 bg-white/[0.02] text-zinc-400 hover:text-zinc-200'
                        )}
                      >
                        <Shield className="h-3.5 w-3.5" /> {r.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Topic input with fuzzy match */}
              <div>
                <label className="mb-2 block text-xs font-medium text-zinc-300">
                  Preferred Topic <span className="text-zinc-500">(optional)</span>
                </label>
                <div className="flex gap-2">
                  <input
                    value={topicInput}
                    onChange={(e) => setTopicInput(e.target.value)}
                    placeholder="Type a debate topic or pick one on the right..."
                    className="flex-1 rounded-xl border border-white/10 bg-zinc-950/70 px-3.5 py-2.5 text-sm text-zinc-100 placeholder-zinc-600 focus:border-emerald-500/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                  />
                  <Button variant="secondary" onClick={checkTopicMatch} disabled={topicInput.trim().length < 3}>
                    Match
                  </Button>
                </div>

                {matchPreview?.matchedTopic && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-xl border border-indigo-500/25 bg-indigo-500/[0.07] px-3 py-2 text-xs">
                    <Sparkles className="h-3.5 w-3.5 text-indigo-300" />
                    <span className="text-zinc-300">Matched curated topic:</span>
                    <span className="font-semibold text-indigo-200">
                      {matchPreview.matchedTopic.title}
                    </span>
                    <Badge tone="indigo">{Math.round(matchPreview.matchScore * 100)}%</Badge>
                  </div>
                )}
              </div>

              {status.status === 'timeout' && (
                <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 p-3 text-xs text-amber-200">
                  Your last search timed out after 2 minutes without finding enough players. Try
                  broadening your selection or starting a room!
                </div>
              )}

              <Button size="lg" loading={busy} onClick={handleStart} className="w-full" icon={<Swords className="h-4 w-4" />}>
                Enter Matchmaking Queue
              </Button>
            </CardBody>
          </Card>

          {/* Curated Topics quick picker */}
          <Card>
            <CardHeader>
              <h2 className="text-base font-semibold text-zinc-100">Curated Topics</h2>
              <p className="text-xs text-zinc-500">Click any topic to load it into your queue</p>
            </CardHeader>
            <CardBody className="max-h-[420px] space-y-2 overflow-y-auto pr-2">
              {topics.length === 0 ? (
                <p className="text-xs text-zinc-500">No curated topics loaded yet.</p>
              ) : (
                topics.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      setTopicInput(t.title);
                      setMatchPreview(null);
                    }}
                    className={cn(
                      'w-full rounded-xl border p-3 text-left transition-all cursor-pointer',
                      topicInput === t.title
                        ? 'border-emerald-500/40 bg-emerald-500/10'
                        : 'border-white/[0.06] bg-white/[0.02] hover:border-white/15'
                    )}
                  >
                    <div className="text-xs font-medium text-zinc-100 leading-snug">{t.title}</div>
                    <div className="mt-1 text-[10px] uppercase tracking-wider text-zinc-500">
                      {t.category}
                    </div>
                  </button>
                ))
              )}
            </CardBody>
          </Card>
        </div>
      )}
    </div>
  );
}
