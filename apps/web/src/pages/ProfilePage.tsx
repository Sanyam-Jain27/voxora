import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AlertCircle, ArrowUpRight, Trophy } from 'lucide-react';
import { ApiError, aiApi } from '../lib/api';
import { eloTier, formatDateTime, modeLabel } from '../lib/format';
import type { CallHistoryItem, ProgressResponse } from '../types/api';
import { Card, CardBody, CardHeader } from '../components/ui/Card';
import { Badge } from '../components/ui/Badge';
import { StatusPill } from '../components/ui/StatusPill';

export function ProfilePage() {
  const [progress, setProgress] = useState<ProgressResponse | null>(null);
  const [calls, setCalls] = useState<CallHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([
      aiApi.get<ProgressResponse>('/api/me/progress'),
      aiApi.get<{ calls: CallHistoryItem[] }>('/api/me/history?limit=50'),
    ])
      .then(([p, h]) => {
        setProgress(p);
        setCalls(h.calls);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Unable to load analytics.'))
      .finally(() => setLoading(false));
  }, []);

  const chartData = (progress?.trend ?? []).map((t, i) => ({
    label: `#${i + 1}`,
    elo: t.eloAfter,
    comm: t.communicationScore,
    domain: t.domainScore,
    overall: t.overallScore,
  }));

  const tier = eloTier(progress?.user.eloRating ?? 1200);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-zinc-50">Progress & ELO Analytics</h1>
          <p className="mt-1 text-sm text-zinc-400">
            Track your deterministic ELO trajectory alongside Communication & Domain AI scores.
          </p>
        </div>
        {progress && (
          <div className="flex items-center gap-3 rounded-2xl border border-amber-500/25 bg-amber-500/[0.06] px-4 py-2.5">
            <Trophy className="h-5 w-5 text-amber-300" />
            <div>
              <div className="font-mono text-lg font-bold text-zinc-50 leading-none tabular-nums">
                {progress.user.eloRating} ELO
              </div>
              <div className={`text-[11px] font-medium ${tier.color}`}>{tier.name} Tier</div>
            </div>
          </div>
        )}
      </div>

      {error && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">
          <AlertCircle className="h-4 w-4 mt-0.5 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="grid lg:grid-cols-2 gap-5">
          <div className="h-72 animate-pulse rounded-2xl bg-white/[0.04]" />
          <div className="h-72 animate-pulse rounded-2xl bg-white/[0.04]" />
        </div>
      ) : (
        <>
          <div className="grid lg:grid-cols-2 gap-5">
            <Card>
              <CardHeader>
                <h2 className="text-base font-semibold text-zinc-100">ELO Rating Trajectory</h2>
                <p className="text-xs text-zinc-500">Updated strictly by Python pairwise ELO math</p>
              </CardHeader>
              <CardBody className="h-64">
                {chartData.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-xs text-zinc-500">
                    Complete rated calls to plot your ELO progression.
                  </div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={chartData}>
                      <defs>
                        <linearGradient id="eloGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#5eaa8c" stopOpacity={0.28} />
                          <stop offset="95%" stopColor="#5eaa8c" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid stroke="rgba(236,233,227,0.06)" strokeDasharray="3 3" />
                      <XAxis dataKey="label" stroke="#91897e" fontSize={11} />
                      <YAxis domain={['auto', 'auto']} stroke="#91897e" fontSize={11} />
                      <Tooltip
                        contentStyle={{
                          background: '#1b1a17',
                          border: '1px solid rgba(236,233,227,0.12)',
                          borderRadius: '10px',
                          fontSize: '12px',
                        }}
                      />
                      <Area
                        type="monotone"
                        dataKey="elo"
                        stroke="#5eaa8c"
                        strokeWidth={2.2}
                        fill="url(#eloGrad)"
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                )}
              </CardBody>
            </Card>

            <Card>
              <CardHeader>
                <h2 className="text-base font-semibold text-zinc-100">AI Rubric Score Trend</h2>
                <p className="text-xs text-zinc-500">Communication (cyan) vs Domain Content (indigo)</p>
              </CardHeader>
              <CardBody className="h-64">
                {chartData.filter((d) => d.overall !== null).length === 0 ? (
                  <div className="flex h-full items-center justify-center text-xs text-zinc-500">
                    No analyzed sessions yet.
                  </div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={chartData}>
                      <CartesianGrid stroke="rgba(236,233,227,0.06)" strokeDasharray="3 3" />
                      <XAxis dataKey="label" stroke="#91897e" fontSize={11} />
                      <YAxis domain={[0, 100]} stroke="#91897e" fontSize={11} />
                      <Tooltip
                        contentStyle={{
                          background: '#1b1a17',
                          border: '1px solid rgba(236,233,227,0.12)',
                          borderRadius: '10px',
                          fontSize: '12px',
                        }}
                      />
                      <Line type="monotone" dataKey="comm" stroke="#6899c7" strokeWidth={2} dot={{ r: 3 }} name="Communication" />
                      <Line type="monotone" dataKey="domain" stroke="#cc9b4b" strokeWidth={2} dot={{ r: 3 }} name="Domain" />
                    </LineChart>
                  </ResponsiveContainer>
                )}
              </CardBody>
            </Card>
          </div>

          {/* Full Call History Table */}
          <Card>
            <CardHeader>
              <h2 className="text-base font-semibold text-zinc-100">Session History</h2>
              <p className="text-xs text-zinc-500">{calls.length} total sessions recorded</p>
            </CardHeader>
            <CardBody className="overflow-x-auto">
              {calls.length === 0 ? (
                <p className="py-8 text-center text-xs text-zinc-500">No calls recorded yet.</p>
              ) : (
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-white/[0.07] text-[11px] uppercase tracking-wider text-zinc-500">
                      <th className="py-2.5 pr-4">Topic</th>
                      <th className="py-2.5 pr-4">Format</th>
                      <th className="py-2.5 pr-4">Status</th>
                      <th className="py-2.5 pr-4 text-right">Score</th>
                      <th className="py-2.5 pr-4 text-right">ELO Δ</th>
                      <th className="py-2.5 pr-4">Date</th>
                      <th className="py-2.5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05]">
                    {calls.map((c) => (
                      <tr key={c.roomId} className="hover:bg-white/[0.02]">
                        <td className="py-3 pr-4 max-w-[260px]">
                          <div className="truncate font-medium text-zinc-100">
                            {c.topic || c.matchedTopic || 'Untitled Discussion'}
                          </div>
                        </td>
                        <td className="py-3 pr-4">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs text-zinc-300">{modeLabel(c.mode)}</span>
                            <Badge tone={c.isRated ? 'amber' : 'neutral'}>
                              {c.isRated ? 'Rated' : 'Casual'}
                            </Badge>
                          </div>
                        </td>
                        <td className="py-3 pr-4">
                          <StatusPill status={c.reportStatus} />
                        </td>
                        <td className="py-3 pr-4 text-right font-mono font-semibold text-zinc-100 tabular-nums">
                          {c.overallScore ?? '—'}
                        </td>
                        <td
                          className={`py-3 pr-4 text-right font-mono font-semibold tabular-nums ${
                            (c.eloDelta ?? 0) > 0
                              ? 'text-emerald-400'
                              : (c.eloDelta ?? 0) < 0
                                ? 'text-rose-400'
                                : 'text-zinc-500'
                          }`}
                        >
                          {c.eloDelta === null || !c.isRated
                            ? '—'
                            : c.eloDelta > 0
                              ? `+${c.eloDelta}`
                              : c.eloDelta}
                        </td>
                        <td className="py-3 pr-4 text-xs text-zinc-500 whitespace-nowrap">
                          {formatDateTime(c.endedAt || c.createdAt)}
                        </td>
                        <td className="py-3 text-right">
                          <Link
                            to={
                              c.callStatus === 'WAITING' || c.callStatus === 'ACTIVE'
                                ? `/rooms/${c.roomId}`
                                : `/rooms/${c.roomId}/report`
                            }
                            className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400 hover:text-emerald-300"
                          >
                            Open <ArrowUpRight className="h-3.5 w-3.5" />
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </CardBody>
          </Card>
        </>
      )}
    </div>
  );
}
