import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  AlertCircle,
  ArrowRight,
  Cpu,
  Database,
  HardDrive,
  Layers,
  RefreshCw,
  Server,
} from 'lucide-react';
import { ApiError, aiApi } from '../lib/api';
import { formatRelativeTime } from '../lib/format';
import type { PipelineOpsResponse, ReadinessResponse } from '../types/api';
import { Card, CardBody, CardHeader } from '../components/ui/Card';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { StatusPill } from '../components/ui/StatusPill';

export function PipelinePage() {
  const [ops, setOps] = useState<PipelineOpsResponse | null>(null);
  const [ready, setReady] = useState<ReadinessResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [o, r] = await Promise.all([
        aiApi.get<PipelineOpsResponse>('/api/ops/pipeline'),
        aiApi.get<ReadinessResponse>('/ready', false).catch(() => null),
      ]);
      setOps(o);
      setReady(r);
      setError(null);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Unable to reach FastAPI ops endpoint on port 8000.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), 5000);
    return () => clearInterval(t);
  }, [refresh]);

  const countCards = [
    { key: 'PENDING', label: 'Pending', tone: 'text-amber-300' },
    { key: 'PUBLISHED', label: 'Published', tone: 'text-cyan-300' },
    { key: 'PROCESSING', label: 'Processing', tone: 'text-indigo-300' },
    { key: 'COMPLETED', label: 'Completed', tone: 'text-emerald-300' },
    { key: 'DEAD', label: 'Dead (DLQ)', tone: 'text-rose-300' },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-zinc-50">
            Your AI Pipeline Ops
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            Scoped to your meetings only — outbox queue, Kafka job status, LLM chain & health checks.
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={refresh} icon={<RefreshCw className="h-3.5 w-3.5" />}>
          Refresh
        </Button>
      </div>

      {error && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">
          <AlertCircle className="h-4 w-4 mt-0.5 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {/* Architecture Pipeline Visual */}
      <Card className="p-5 overflow-x-auto">
        <div className="flex items-center justify-between gap-2 min-w-[680px]">
          {[
            { icon: Database, title: 'Postgres Outbox', sub: 'Same Tx as call end' },
            { icon: Server, title: 'Outbox Relay', sub: 'SKIP LOCKED poll' },
            { icon: Layers, title: 'Kafka Broker', sub: ops?.kafkaTopics.finalized || 'transcript.finalized' },
            { icon: Cpu, title: 'LangGraph Worker', sub: 'Coach || Domain → Synth → Critic' },
            { icon: HardDrive, title: 'Atomic Save + ELO', sub: 'Report, Notes, MCQs' },
          ].map((stage, i, arr) => {
            const Icon = stage.icon;
            return (
              <div key={stage.title} className="flex items-center gap-2 flex-1">
                <div className="flex-1 rounded-xl border border-white/[0.08] bg-zinc-950/60 p-3 text-center">
                  <Icon className="mx-auto h-4 w-4 text-emerald-400 mb-1.5" />
                  <div className="text-xs font-semibold text-zinc-100">{stage.title}</div>
                  <div className="mt-0.5 text-[10px] text-zinc-500 truncate">{stage.sub}</div>
                </div>
                {i < arr.length - 1 && (
                  <ArrowRight className="h-4 w-4 shrink-0 text-zinc-600" />
                )}
              </div>
            );
          })}
        </div>
      </Card>

      {/* Queue Depth Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
        {countCards.map((c) => (
          <Card key={c.key} className="p-4">
            <div className="text-xs font-medium text-zinc-400">{c.label}</div>
            <div className={`mt-2 text-3xl font-bold tabular-nums ${c.tone}`}>
              {loading ? '—' : ops?.counts[c.key] ?? 0}
            </div>
          </Card>
        ))}
      </div>

      {/* Health Probes & LLM Providers */}
      <div className="grid md:grid-cols-2 gap-5">
        <Card>
          <CardHeader>
            <h2 className="text-base font-semibold text-zinc-100 flex items-center gap-2">
              <Activity className="h-4 w-4 text-emerald-400" /> Service Readiness
            </h2>
          </CardHeader>
          <CardBody className="space-y-2.5">
            {Object.entries(ready?.checks ?? { postgres: false, redis: false, storage: false }).map(
              ([name, ok]) => (
                <div
                  key={name}
                  className="flex items-center justify-between rounded-xl border border-white/[0.06] bg-white/[0.02] px-4 py-2.5"
                >
                  <span className="text-sm font-medium capitalize text-zinc-200">{name}</span>
                  <Badge tone={ok ? 'emerald' : 'rose'}>
                    <span className={`h-1.5 w-1.5 rounded-full ${ok ? 'bg-emerald-400' : 'bg-rose-400'}`} />
                    {ok ? 'Healthy' : 'Unavailable'}
                  </Badge>
                </div>
              )
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader>
            <h2 className="text-base font-semibold text-zinc-100 flex items-center gap-2">
              <Cpu className="h-4 w-4 text-indigo-300" /> LLM Fallback Chain
            </h2>
          </CardHeader>
          <CardBody className="space-y-2.5">
            {(ops?.providers ?? []).map((p, idx) => (
              <div
                key={p.name}
                className="flex items-center justify-between rounded-xl border border-white/[0.06] bg-white/[0.02] px-4 py-2.5"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold uppercase text-zinc-100">{p.name}</span>
                    <Badge tone={idx === 0 ? 'indigo' : 'neutral'}>
                      {idx === 0 ? 'Primary' : 'Fallback'}
                    </Badge>
                  </div>
                  <div className="font-mono text-[11px] text-zinc-500 mt-0.5">{p.model}</div>
                </div>
                <Badge tone={p.configured ? 'emerald' : 'amber'}>
                  {p.configured ? 'Configured' : 'Missing Key'}
                </Badge>
              </div>
            ))}

            {ops && (
              <div className="mt-3 grid grid-cols-3 gap-2 pt-2 border-t border-white/[0.06] text-center">
                <div>
                  <div className="font-mono text-base font-bold text-zinc-100 tabular-nums">
                    {ops.totals.reports}
                  </div>
                  <div className="text-[10px] text-zinc-500">Reports</div>
                </div>
                <div>
                  <div className="font-mono text-base font-bold text-zinc-100 tabular-nums">
                    {ops.totals.notes}
                  </div>
                  <div className="text-[10px] text-zinc-500">Notes</div>
                </div>
                <div>
                  <div className="font-mono text-base font-bold text-zinc-100 tabular-nums">
                    {ops.totals.mcqs}
                  </div>
                  <div className="text-[10px] text-zinc-500">MCQs</div>
                </div>
              </div>
            )}
          </CardBody>
        </Card>
      </div>

      {/* Recent Outbox Jobs */}
      <Card>
        <CardHeader>
          <h2 className="text-base font-semibold text-zinc-100">Recent Outbox Jobs</h2>
          <p className="text-xs text-zinc-500">
            DLQ topic: <span className="font-mono text-zinc-400">{ops?.kafkaTopics.dlq || 'voxora.transcript.dlq'}</span>
          </p>
        </CardHeader>
        <CardBody className="overflow-x-auto">
          {!ops || ops.recentJobs.length === 0 ? (
            <p className="py-8 text-center text-xs text-zinc-500">No outbox jobs yet.</p>
          ) : (
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/[0.07] text-[11px] uppercase tracking-wider text-zinc-500">
                  <th className="py-2.5 pr-4">Room / Topic</th>
                  <th className="py-2.5 pr-4">Status</th>
                  <th className="py-2.5 pr-4">Attempts</th>
                  <th className="py-2.5 pr-4">Worker</th>
                  <th className="py-2.5 pr-4">Updated</th>
                  <th className="py-2.5">Error</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {ops.recentJobs.map((j) => (
                  <tr key={j.id} className="hover:bg-white/[0.02]">
                    <td className="py-3 pr-4">
                      <Link
                        to={`/rooms/${j.roomId}/report`}
                        className="font-medium text-zinc-100 hover:text-emerald-300"
                      >
                        {j.topic || j.roomId.slice(0, 8)}
                      </Link>
                      <div className="font-mono text-[10px] text-zinc-500">{j.roomId.slice(0, 12)}…</div>
                    </td>
                    <td className="py-3 pr-4">
                      <StatusPill status={j.status} />
                    </td>
                    <td className="py-3 pr-4 font-mono text-zinc-300 tabular-nums">
                      {j.attempts}/{j.maxAttempts}
                    </td>
                    <td className="py-3 pr-4 font-mono text-zinc-500">{j.lockedBy || '—'}</td>
                    <td className="py-3 pr-4 text-zinc-500 whitespace-nowrap">
                      {formatRelativeTime(j.updatedAt)}
                    </td>
                    <td className="py-3 max-w-[240px] truncate text-rose-300/90">
                      {j.lastError || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
