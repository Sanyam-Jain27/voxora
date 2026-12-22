const list = (value: string | undefined, fallback: string): number[] =>
  (value || fallback)
    .split(',')
    .map((x) => Number(x.trim()))
    .filter((n) => Number.isFinite(n) && n >= 0);

export const workerCfg = {
  backoffSeconds: list(process.env.WORKER_BACKOFF_SECONDS, '30,120,600,1800'),
  reapEveryMs: Number(process.env.WORKER_REAP_EVERY_MS || 60000),
  stuckAfterSec: Number(process.env.WORKER_STUCK_AFTER_SEC || 600),
  heartbeatMs: 5000,
  dlqPublishRetries: 3,
};
