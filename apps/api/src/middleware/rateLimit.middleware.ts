import crypto from "crypto";
import { NextFunction, Request, Response } from "express";
import { redis } from "../services/redis.client";
import { AuthRequest } from "./auth.middleware";

export type RateLimitScope = "ip" | "account";

interface LimiterConfig {
  namespace: string;
  scope: RateLimitScope;
  limit: number;
  windowSeconds: number;
  failOpen?: boolean;
}

const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]
local cutoff = now - window

redis.call('ZREMRANGEBYSCORE', key, 0, cutoff)
local current = redis.call('ZCARD', key)

if current >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local retryAfterMs = window
  if oldest[2] ~= nil then
    retryAfterMs = math.max(0, (tonumber(oldest[2]) + window) - now)
  end
  return {0, current, retryAfterMs}
end

redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window + 1000)
return {1, current + 1, 0}
`;

function getClientIp(req: Request): string {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.length > 0) {
    return forwarded.split(",")[0].trim();
  }
  return req.ip ?? req.socket.remoteAddress ?? "unknown";
}

export function slidingWindowLimiter(config: LimiterConfig) {
  const { namespace, scope, limit, windowSeconds, failOpen = false } = config;
  const windowMs = windowSeconds * 1000;

  return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    const identifier = scope === "ip" ? getClientIp(req) : req.userId;
    if (!identifier) {
      res.status(401).json({ error: "Authentication required for account rate limit" });
      return;
    }

    const key = `rl:${namespace}:${scope}:${identifier}`;
    const nowMs = Date.now();
    const member = `${nowMs}-${crypto.randomUUID()}`;

    try {
      const [allowed, count, retryAfterMs] = (await redis.eval(
        SLIDING_WINDOW_LUA,
        1,
        key,
        String(nowMs),
        String(windowMs),
        String(limit),
        member
      )) as [number, number, number];

      res.setHeader("X-RateLimit-Limit", String(limit));
      res.setHeader("X-RateLimit-Remaining", String(Math.max(0, limit - count)));
      res.setHeader("X-RateLimit-Window", String(windowSeconds));

      if (allowed === 0) {
        const retryAfterSec = Math.max(1, Math.ceil(retryAfterMs / 1000));
        res.setHeader("Retry-After", String(retryAfterSec));
        res.status(429).json({
          error: "Rate limit exceeded",
          scope,
          retry_after_seconds: retryAfterSec,
        });
        return;
      }

      next();
    } catch (err) {
      console.error(`Rate limiter error (${namespace}):`, err);
      if (failOpen) {
        next();
        return;
      }
      res.status(503).json({ error: "Rate limiter unavailable" });
    }
  };
}