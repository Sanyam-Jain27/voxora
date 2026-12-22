import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  AudioWaveform,
  BrainCircuit,
  ShieldCheck,
  Sparkles,
  Swords,
  Trophy,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { ApiError } from '../lib/api';
import { Button } from '../components/ui/Button';
import { cn } from '../lib/cn';

const DEMO_USERS = ['alice', 'bob', 'carol', 'dave', 'erin'];

export function AuthPage({ initialMode = 'login' }: { initialMode?: 'login' | 'register' }) {
  const [mode, setMode] = useState<'login' | 'register'>(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [retryAfter, setRetryAfter] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const { login, register } = useAuth();
  const navigate = useNavigate();

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setRetryAfter(null);
    setSubmitting(true);
    try {
      if (mode === 'login') {
        await login(email.trim(), password);
      } else {
        await register(email.trim(), password, displayName.trim());
      }
      navigate('/');
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        if (err.status === 429 && err.retryAfterSeconds) setRetryAfter(err.retryAfterSeconds);
      } else {
        setError('Something went wrong. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const quickFill = (name: string) => {
    setMode('login');
    setEmail(`${name}@voxora.test`);
    setPassword('Test@1234');
    setError(null);
  };

  return (
    <div className="min-h-screen grid lg:grid-cols-12">
      {/* Left showcase column */}
      <div className="hidden lg:flex lg:col-span-7 flex-col justify-between border-r border-white/[0.07] bg-[#161513] p-12 relative overflow-hidden">
        <div className="relative z-10 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500 text-zinc-50">
            <AudioWaveform className="h-5 w-5" strokeWidth={2.2} />
          </div>
          <div>
            <span className="text-lg font-semibold tracking-tight text-zinc-50">Voxora</span>
            <p className="text-[11px] uppercase tracking-[0.14em] text-zinc-500">
              Communication Arena
            </p>
          </div>
        </div>

        <div className="relative z-10 max-w-xl">
          <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 text-xs font-medium text-zinc-300 mb-6">
            <Sparkles className="h-3.5 w-3.5 text-emerald-400" />
            Practice speaking with real people
          </div>
          <h1 className="font-serif text-5xl xl:text-6xl leading-[1.06] tracking-tight text-zinc-50">
            Have real conversations,{' '}
            <span className="italic text-emerald-300">get sharper every week.</span>
          </h1>
          <p className="mt-5 text-base leading-relaxed text-zinc-400">
            Join 1-on-1 conversations or group discussions matched by topic, duration, and skill
            level. After every call, review your transcript, structured feedback, practice quiz,
            and personal revision notes in one calm workspace.
          </p>

          <div className="mt-10 grid grid-cols-3 gap-4">
            {[
              {
                icon: Swords,
                title: 'ELO Matchmaking',
                desc: '1-on-1 & GD rooms with expanding rating windows',
              },
              {
                icon: BrainCircuit,
                title: '4-Agent AI Review',
                desc: 'Coach, Domain, Synth & Critic in LangGraph',
              },
              {
                icon: ShieldCheck,
                title: 'Outbox + Kafka',
                desc: 'Atomic job dispatch with retries & DLQ safety',
              },
            ].map((f) => {
              const Icon = f.icon;
              return (
                <div
                  key={f.title}
                  className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4 backdrop-blur"
                >
                  <Icon className="h-5 w-5 text-emerald-400 mb-2.5" />
                  <div className="text-sm font-semibold text-zinc-100">{f.title}</div>
                  <p className="mt-1 text-xs leading-relaxed text-zinc-500">{f.desc}</p>
                </div>
              );
            })}
          </div>
        </div>

        <div className="relative z-10 flex items-center gap-6 text-xs text-zinc-500">
          <span className="inline-flex items-center gap-1.5">
            <Trophy className="h-3.5 w-3.5 text-amber-300" />
            Deterministic Pairwise ELO (K=24)
          </span>
          <span>FastAPI · PostgreSQL · Redis · Kafka · SeaweedFS/R2</span>
        </div>
      </div>

      {/* Right form column */}
      <div className="lg:col-span-5 flex items-center justify-center p-6 sm:p-10">
        <div className="w-full max-w-md">
          <div className="mb-8 flex items-center gap-2.5 lg:hidden">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500 text-zinc-50">
              <AudioWaveform className="h-5 w-5" />
            </div>
            <div>
              <span className="text-lg font-semibold text-zinc-50">Voxora</span>
              <p className="text-[10px] uppercase tracking-wider text-zinc-500">Communication Arena</p>
            </div>
          </div>

          <div className="rounded-2xl border border-white/[0.08] bg-zinc-900 p-7 sm:p-8 shadow-lg">
            <div className="mb-6 flex rounded-xl border border-white/10 bg-zinc-950/70 p-1">
              {(['login', 'register'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => {
                    setMode(tab);
                    setError(null);
                  }}
                  className={cn(
                    'flex-1 rounded-lg py-2 text-sm font-medium transition-all cursor-pointer',
                    mode === tab
                      ? 'bg-zinc-800 text-zinc-50 shadow-sm'
                      : 'text-zinc-500 hover:text-zinc-300'
                  )}
                >
                  {tab === 'login' ? 'Sign In' : 'Create Account'}
                </button>
              ))}
            </div>

            <h2 className="text-xl font-semibold tracking-tight text-zinc-50">
              {mode === 'login' ? 'Welcome back' : 'Start your speaking journey'}
            </h2>
            <p className="mt-1 text-sm text-zinc-400">
              {mode === 'login'
                ? 'Sign in with your Voxora account to join rooms and view AI feedback.'
                : 'Your profile begins at 1200 ELO with personalized AI memory.'}
            </p>

            {error && (
              <div className="mt-5 flex items-start gap-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-rose-400" />
                <div>
                  <p>{error}</p>
                  {retryAfter !== null && (
                    <p className="mt-1 text-xs text-rose-300/80">
                      Rate limited — please wait {retryAfter}s before trying again.
                    </p>
                  )}
                </div>
              </div>
            )}

            <form onSubmit={handleSubmit} className="mt-6 space-y-4">
              {mode === 'register' && (
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                    Display Name
                  </label>
                  <input
                    type="text"
                    required
                    minLength={2}
                    maxLength={40}
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="e.g. Aarav Mehta"
                    className="w-full rounded-xl border border-white/10 bg-zinc-950/70 px-3.5 py-2.5 text-sm text-zinc-100 placeholder-zinc-600 focus:border-emerald-500/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                  />
                </div>
              )}

              <div>
                <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                  Email Address
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full rounded-xl border border-white/10 bg-zinc-950/70 px-3.5 py-2.5 text-sm text-zinc-100 placeholder-zinc-600 focus:border-emerald-500/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-zinc-300">Password</label>
                <input
                  type="password"
                  required
                  minLength={mode === 'register' ? 8 : 1}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === 'register' ? 'At least 8 characters' : 'Enter password'}
                  className="w-full rounded-xl border border-white/10 bg-zinc-950/70 px-3.5 py-2.5 text-sm text-zinc-100 placeholder-zinc-600 focus:border-emerald-500/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                />
              </div>

              <Button type="submit" size="lg" loading={submitting} className="w-full mt-2">
                {mode === 'login' ? 'Sign In to Arena' : 'Create Free Account'}
              </Button>
            </form>

            {/* Quick-fill seeded local test accounts */}
            <div className="mt-6 border-t border-white/[0.07] pt-5">
              <div className="mb-2.5 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                Local Seed Users (Test@1234)
              </div>
              <div className="flex flex-wrap gap-1.5">
                {DEMO_USERS.map((u) => (
                  <button
                    key={u}
                    type="button"
                    onClick={() => quickFill(u)}
                    className="rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1 text-xs font-medium text-zinc-300 hover:border-emerald-500/40 hover:text-emerald-300 transition-colors cursor-pointer capitalize"
                  >
                    {u}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
