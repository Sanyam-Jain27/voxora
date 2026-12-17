import { Socket } from 'socket.io';
import { checkLimits, LimitResult } from '../services/rateLimiter';
import { rateLimits } from '../config/rateLimits';
import { normalizeIp } from '../utils/ip';
import { AuthUser } from '../utils/token';

export type SocketLimitKind = 'signal' | 'transcript';

export function getSocketIp(socket: Socket): string {
  const fwd = socket.handshake.headers['x-forwarded-for'];
  const raw = Array.isArray(fwd) ? fwd[fwd.length - 1] : fwd;
  if (raw) {
    const parts = raw.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length > 0) return normalizeIp(parts[parts.length - 1]);
  }
  return normalizeIp(socket.handshake.address);
}

export async function checkSocketLimit(
  socket: Socket,
  kind: SocketLimitKind
): Promise<LimitResult> {
  const user = socket.data.user as AuthUser;
  const userRule = kind === 'signal' ? rateLimits.socketSignalUser : rateLimits.socketTranscriptUser;
  const ipRule = kind === 'signal' ? rateLimits.socketSignalIp : rateLimits.socketTranscriptIp;

  try {
    return await checkLimits([
      { key: 'rl:user:socket:' + kind + ':' + user.id, ...userRule },
      { key: 'rl:ip:socket:' + kind + ':' + getSocketIp(socket), ...ipRule },
    ]);
  } catch (err) {
    // If Redis is down we let the event through instead of breaking live calls.
    console.error('Socket rate limiter error (allowing event):', err);
    return { allowed: true, limit: 0, remaining: 0, resetSec: 0, retryAfterSec: 0 };
  }
}
