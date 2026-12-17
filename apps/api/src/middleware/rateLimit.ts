import { Request, Response, NextFunction } from 'express';
import { checkLimits, LimitRule, LimitResult } from '../services/rateLimiter';
import { getClientIp } from '../utils/ip';
import { rateLimits, RateRule } from '../config/rateLimits';

function setHeaders(res: Response, r: LimitResult): void {
  res.setHeader('X-RateLimit-Limit', String(r.limit));
  res.setHeader('X-RateLimit-Remaining', String(r.remaining));
  res.setHeader('X-RateLimit-Reset', String(Math.ceil(Date.now() / 1000) + r.resetSec));
}

async function run(rules: LimitRule[], res: Response, next: NextFunction): Promise<void> {
  let result: LimitResult;
  try {
    result = await checkLimits(rules);
  } catch (err) {
    // If Redis is down we let the request through instead of blocking everyone.
    console.error('Rate limiter error (allowing request):', err);
    next();
    return;
  }

  setHeaders(res, result);
  if (!result.allowed) {
    res.setHeader('Retry-After', String(result.retryAfterSec));
    res.status(429).json({
      error: 'Too many requests',
      retryAfterSeconds: result.retryAfterSec,
    });
    return;
  }
  next();
}

// Public routes: limited by IP only.
export function ipLimiter(route: string, rule: RateRule = rateLimits.publicDefault) {
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = getClientIp(req);
    run([{ key: 'rl:ip:' + route + ':' + ip, ...rule }], res, next);
  };
}

// Login: limited by IP and by the account (email) being tried.
export function loginLimiter() {
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = getClientIp(req);
    const rules: LimitRule[] = [{ key: 'rl:login:ip:' + ip, ...rateLimits.loginIp }];

    const email = req.body && req.body.email;
    if (typeof email === 'string' && email.length > 0 && email.length <= 254) {
      rules.push({
        key: 'rl:login:acct:' + email.trim().toLowerCase(),
        ...rateLimits.loginAccount,
      });
    }
    run(rules, res, next);
  };
}

// Logged-in routes: limited by user ID and by IP. Use it AFTER authMiddleware.
export function userLimiter(
  route: string,
  userRule: RateRule = rateLimits.authedUser,
  ipRule: RateRule = rateLimits.authedIp
) {
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = getClientIp(req);
    const rules: LimitRule[] = [{ key: 'rl:ip:' + route + ':' + ip, ...ipRule }];
    if (req.user) {
      rules.push({ key: 'rl:user:' + route + ':' + req.user.id, ...userRule });
    }
    run(rules, res, next);
  };
}
