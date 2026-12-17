import { redis } from '../db/redis';

export interface LimitRule {
  key: string;
  limit: number;
  windowSec: number;
}

export interface LimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetSec: number;
  retryAfterSec: number;
}

// Counts one hit and sets the expiry on the first hit, as one atomic step.
const HIT_SCRIPT = `
local c = redis.call('INCR', KEYS[1])
if c == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {c, ttl}
`;

async function hit(rule: LimitRule): Promise<LimitResult> {
  const [count, ttlMs] = (await redis.eval(
    HIT_SCRIPT,
    1,
    rule.key,
    rule.windowSec * 1000
  )) as [number, number];

  const resetSec = Math.max(1, Math.ceil(ttlMs / 1000));
  const allowed = count <= rule.limit;
  return {
    allowed,
    limit: rule.limit,
    remaining: Math.max(0, rule.limit - count),
    resetSec,
    retryAfterSec: allowed ? 0 : resetSec,
  };
}

// Checks every rule (for example the IP rule AND the account rule).
// If any one is exceeded the request is blocked. Returns the strictest result.
export async function checkLimits(rules: LimitRule[]): Promise<LimitResult> {
  const results = await Promise.all(rules.map(hit));

  const blocked = results.filter((r) => !r.allowed);
  if (blocked.length > 0) {
    return blocked.reduce((a, b) => (b.retryAfterSec > a.retryAfterSec ? b : a));
  }
  return results.reduce((a, b) => (b.remaining < a.remaining ? b : a));
}
