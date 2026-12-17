import { Request } from 'express';

export function normalizeIp(raw?: string | null): string {
  if (!raw) return 'unknown';
  return raw.replace(/^::ffff:/, '');
}

export function getClientIp(req: Request): string {
  return normalizeIp(req.ip || req.socket.remoteAddress);
}
