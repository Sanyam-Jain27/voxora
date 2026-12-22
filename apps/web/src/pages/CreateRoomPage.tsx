import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertCircle, ArrowRight, Clock, LogIn, PlusSquare, Shield, Sparkles, Swords, Users } from 'lucide-react';
import { ApiError, coreApi } from '../lib/api';
import type { Room, RoomMode, Topic, TopicMatchResponse } from '../types/api';
import { Card, CardBody, CardHeader } from '../components/ui/Card';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { cn } from '../lib/cn';

export function CreateRoomPage() {
  const navigate = useNavigate();
  const [mode, setMode] = useState<RoomMode>('ONE_ON_ONE');
  const [duration, setDuration] = useState<10 | 20>(10);
  const [isRated, setIsRated] = useState(true);
  const [maxParticipants, setMaxParticipants] = useState(4);
  const [topic, setTopic] = useState('');
  const [topics, setTopics] = useState<Topic[]>([]);
  const [matchResult, setMatchResult] = useState<TopicMatchResponse | null>(null);
  const [creating, setCreating] = useState(false);

  const [joinId, setJoinId] = useState('');
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    coreApi
      .get<{ topics: Topic[] }>('/api/topics', false)
      .then((res) => setTopics(res.topics.slice(0, 14)))
      .catch(() => {});
  }, []);

  const previewTopic = async () => {
    if (topic.trim().length < 3) return;
    try {
      const res = await coreApi.post<TopicMatchResponse>('/api/topics/match', { topic: topic.trim() });
      setMatchResult(res);
    } catch {
      setMatchResult(null);
    }
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setCreating(true);
    try {
      const body: Record<string, unknown> = {
        mode,
        isRated,
        durationMinutes: duration,
      };
      if (topic.trim().length >= 3) body.topic = topic.trim();
      if (mode === 'CUSTOM') body.maxParticipants = maxParticipants;
      const res = await coreApi.post<{ room: Room }>('/api/rooms', body);
      navigate(`/rooms/${res.room.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create room.');
    } finally {
      setCreating(false);
    }
  };

  const handleJoin = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = joinId.trim();
    if (!cleaned) return;
    setError(null);
    setJoining(true);
    try {
      await coreApi.post<{ room: Room }>(`/api/rooms/${cleaned}/join`);
      navigate(`/rooms/${cleaned}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not join that room.');
    } finally {
      setJoining(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-zinc-50">Create or Join a Room</h1>
        <p className="mt-1 text-sm text-zinc-400">
          Host a structured 1-on-1 debate, Group Discussion, or Custom room with up to 4 seats.
        </p>
      </div>

      {error && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">
          <AlertCircle className="h-4 w-4 mt-0.5 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      <div className="grid lg:grid-cols-3 gap-6">
        <Card className="lg:col-span-2">
          <CardHeader>
            <h2 className="text-base font-semibold text-zinc-100">New Room Configuration</h2>
          </CardHeader>
          <CardBody>
            <form onSubmit={handleCreate} className="space-y-5">
              <div>
                <label className="mb-2 block text-xs font-medium text-zinc-300">Room Mode</label>
                <div className="grid grid-cols-3 gap-2.5">
                  {[
                    { id: 'ONE_ON_ONE' as const, label: '1-on-1', sub: '2 seats', icon: Swords },
                    { id: 'GD' as const, label: 'GD', sub: '4 seats', icon: Users },
                    { id: 'CUSTOM' as const, label: 'Custom', sub: '2–4 seats', icon: PlusSquare },
                  ].map((m) => {
                    const Icon = m.icon;
                    const active = mode === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setMode(m.id)}
                        className={cn(
                          'rounded-xl border p-3 text-left transition-all cursor-pointer',
                          active
                            ? 'border-emerald-500/50 bg-emerald-500/12 text-emerald-200'
                            : 'border-white/[0.08] bg-white/[0.02] text-zinc-300 hover:border-white/20'
                        )}
                      >
                        <Icon className="h-4 w-4 mb-1.5" />
                        <div className="text-sm font-semibold">{m.label}</div>
                        <div className="text-[11px] text-zinc-500">{m.sub}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {mode === 'CUSTOM' && (
                <div>
                  <label className="mb-2 block text-xs font-medium text-zinc-300">
                    Max Participants: <span className="font-mono text-emerald-300">{maxParticipants}</span>
                  </label>
                  <div className="flex gap-2">
                    {[2, 3, 4].map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setMaxParticipants(n)}
                        className={cn(
                          'flex-1 rounded-xl border py-2 text-sm font-medium cursor-pointer transition-all',
                          maxParticipants === n
                            ? 'border-emerald-500/50 bg-emerald-500/12 text-emerald-300'
                            : 'border-white/10 bg-white/[0.02] text-zinc-400'
                        )}
                      >
                        {n} seats
                      </button>
                    ))}
                  </div>
                </div>
              )}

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
                          'flex flex-1 items-center justify-center gap-1.5 rounded-xl border py-2.5 text-sm font-medium cursor-pointer transition-all',
                          duration === min
                            ? 'border-emerald-500/50 bg-emerald-500/12 text-emerald-300'
                            : 'border-white/10 bg-white/[0.02] text-zinc-400'
                        )}
                      >
                        <Clock className="h-3.5 w-3.5" /> {min} min
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="mb-2 block text-xs font-medium text-zinc-300">Rating Impact</label>
                  <div className="flex gap-2">
                    {[
                      { val: true, label: 'Rated' },
                      { val: false, label: 'Casual' },
                    ].map((opt) => (
                      <button
                        key={String(opt.val)}
                        type="button"
                        onClick={() => setIsRated(opt.val)}
                        className={cn(
                          'flex flex-1 items-center justify-center gap-1.5 rounded-xl border py-2.5 text-sm font-medium cursor-pointer transition-all',
                          isRated === opt.val
                            ? opt.val
                              ? 'border-amber-500/50 bg-amber-500/12 text-amber-200'
                              : 'border-cyan-500/50 bg-cyan-500/12 text-cyan-200'
                            : 'border-white/10 bg-white/[0.02] text-zinc-400'
                        )}
                      >
                        <Shield className="h-3.5 w-3.5" /> {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div>
                <label className="mb-2 block text-xs font-medium text-zinc-300">
                  Discussion Topic
                </label>
                <div className="flex gap-2">
                  <input
                    value={topic}
                    onChange={(e) => setTopic(e.target.value)}
                    placeholder="e.g. Should AI-generated code require stricter licensing?"
                    className="flex-1 rounded-xl border border-white/10 bg-zinc-950/70 px-3.5 py-2.5 text-sm text-zinc-100 placeholder-zinc-600 focus:border-emerald-500/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                  />
                  <Button type="button" variant="secondary" onClick={previewTopic} disabled={topic.trim().length < 3}>
                    Check Match
                  </Button>
                </div>

                {matchResult?.matchedTopic && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-xl border border-indigo-500/25 bg-indigo-500/[0.07] px-3 py-2 text-xs">
                    <Sparkles className="h-3.5 w-3.5 text-indigo-300" />
                    <span className="text-zinc-300">Closest curated topic:</span>
                    <span className="font-semibold text-indigo-200">{matchResult.matchedTopic.title}</span>
                    <Badge tone="indigo">{Math.round(matchResult.matchScore * 100)}%</Badge>
                  </div>
                )}

                {topics.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {topics.slice(0, 6).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setTopic(t.title)}
                        className="rounded-lg border border-white/[0.08] bg-white/[0.02] px-2.5 py-1 text-[11px] text-zinc-400 hover:border-emerald-500/40 hover:text-emerald-300 transition-colors cursor-pointer"
                      >
                        {t.title}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <Button type="submit" size="lg" loading={creating} className="w-full" icon={<PlusSquare className="h-4 w-4" />}>
                Launch Room
              </Button>
            </form>
          </CardBody>
        </Card>

        {/* Join existing room */}
        <Card className="h-fit">
          <CardHeader>
            <h2 className="text-base font-semibold text-zinc-100">Join by Room ID</h2>
            <p className="text-xs text-zinc-500">Paste a room UUID shared by your host</p>
          </CardHeader>
          <CardBody>
            <form onSubmit={handleJoin} className="space-y-4">
              <input
                value={joinId}
                onChange={(e) => setJoinId(e.target.value)}
                placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                className="w-full rounded-xl border border-white/10 bg-zinc-950/70 px-3.5 py-2.5 font-mono text-xs text-zinc-100 placeholder-zinc-600 focus:border-emerald-500/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
              />
              <Button
                type="submit"
                variant="secondary"
                loading={joining}
                disabled={!joinId.trim()}
                className="w-full"
                icon={<LogIn className="h-4 w-4" />}
              >
                Join Room
              </Button>
            </form>

            <div className="mt-6 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3.5 text-xs text-zinc-400 space-y-1.5">
              <div className="font-semibold text-zinc-200 flex items-center gap-1.5">
                <ArrowRight className="h-3.5 w-3.5 text-emerald-400" /> How calls start
              </div>
              <p>
                The countdown timer begins automatically once the 2nd participant joins the room.
                Speak live or send transcript chunks — AI analysis triggers automatically when the
                call ends.
              </p>
            </div>
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
