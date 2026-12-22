from __future__ import annotations

import logging
import math
import time
from dataclasses import dataclass

from fastapi import Depends, HTTPException, Request, Response, status

from app.core.config import get_settings
from app.core.security import AuthUser, get_current_user
from app.db.redis import get_redis

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class LimitRule:
    key: str
    limit: int
    window_sec: int


@dataclass(frozen=True)
class LimitResult:
    allowed: bool
    limit: int
    remaining: int
    reset_sec: int
    retry_after_sec: int


# Atomic Redis Sliding Window Counter (approximates a true rolling window using
# two fixed buckets weighted by elapsed time inside the current window).
# Uses O(1) memory per key, unlike ZSET sliding window logs.
SLIDING_WINDOW_LUA = """
local current_key = KEYS[1]
local prev_key = KEYS[2]
local limit = tonumber(ARGV[1])
local window_ms = tonumber(ARGV[2])
local now_ms = tonumber(ARGV[3])

local curr_window_start = math.floor(now_ms / window_ms) * window_ms
local elapsed_ms = now_ms - curr_window_start
local weight = (window_ms - elapsed_ms) / window_ms

local prev_count = tonumber(redis.call('GET', prev_key) or '0')
local curr_count = tonumber(redis.call('GET', current_key) or '0')
local estimated = curr_count + (prev_count * weight)

local reset_ms = window_ms - elapsed_ms
if reset_ms < 1000 then reset_ms = 1000 end

if estimated + 1 > limit then
  return {0, math.floor(estimated + 0.5), reset_ms}
end

local new_curr = redis.call('INCR', current_key)
if new_curr == 1 then
  redis.call('PEXPIRE', current_key, window_ms * 2)
end
local updated_est = new_curr + (prev_count * weight)
return {1, math.floor(updated_est + 0.5), reset_ms}
"""


def compute_sliding_window_estimate(
    curr_count: int, prev_count: int, elapsed_ms: int, window_ms: int
) -> float:
    """Pure helper used in unit tests to verify sliding window weighting math."""
    clamped = max(0, min(elapsed_ms, window_ms))
    weight = (window_ms - clamped) / window_ms
    return curr_count + prev_count * weight


def get_client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for")
    if fwd:
        last = fwd.split(",")[-1].strip()
        if last:
            return last.removeprefix("::ffff:")
    if request.client and request.client.host:
        return request.client.host.removeprefix("::ffff:")
    return "unknown"


async def check_limits(rules: list[LimitRule]) -> LimitResult:
    redis = get_redis()
    now_ms = int(time.time() * 1000)
    results: list[LimitResult] = []

    for rule in rules:
        window_ms = rule.window_sec * 1000
        bucket = now_ms // window_ms
        curr_key = f"{rule.key}:{bucket}"
        prev_key = f"{rule.key}:{bucket - 1}"
        allowed_raw, count_raw, reset_ms_raw = await redis.eval(
            SLIDING_WINDOW_LUA,
            2,
            curr_key,
            prev_key,
            rule.limit,
            window_ms,
            now_ms,
        )
        allowed = int(allowed_raw) == 1
        reset_sec = max(1, math.ceil(int(reset_ms_raw) / 1000))
        remaining = max(0, rule.limit - int(count_raw))
        results.append(
            LimitResult(
                allowed=allowed,
                limit=rule.limit,
                remaining=remaining,
                reset_sec=reset_sec,
                retry_after_sec=0 if allowed else reset_sec,
            )
        )

    blocked = [r for r in results if not r.allowed]
    if blocked:
        return max(blocked, key=lambda r: r.retry_after_sec)
    return min(results, key=lambda r: r.remaining)


def user_rate_limit(route_name: str, user_limit: int | None = None, ip_limit: int | None = None):
    async def _dependency(
        request: Request,
        response: Response,
        user: AuthUser = Depends(get_current_user),
    ) -> AuthUser:
        settings = get_settings()
        u_lim = user_limit or settings.rate_limit_user_per_min
        ip_lim = ip_limit or settings.rate_limit_ip_per_min
        ip = get_client_ip(request)
        rules = [
            LimitRule(key=f"rl:py:ip:{route_name}:{ip}", limit=ip_lim, window_sec=60),
            LimitRule(key=f"rl:py:user:{route_name}:{user.id}", limit=u_lim, window_sec=60),
        ]
        try:
            result = await check_limits(rules)
        except Exception as exc:
            logger.warning("rate_limiter_unavailable_fail_open", extra={"error": str(exc)})
            return user

        response.headers["X-RateLimit-Limit"] = str(result.limit)
        response.headers["X-RateLimit-Remaining"] = str(result.remaining)
        response.headers["X-RateLimit-Reset"] = str(int(time.time()) + result.reset_sec)
        if not result.allowed:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Too many requests",
                headers={"Retry-After": str(result.retry_after_sec)},
            )
        return user

    return _dependency
