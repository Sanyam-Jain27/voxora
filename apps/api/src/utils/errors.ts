import { Response } from 'express';

export class HttpError extends Error {
  status: number;
  extra?: Record<string, unknown>;

  constructor(status: number, message: string, extra?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export function sendError(res: Response, err: unknown): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message, ...(err.extra || {}) });
    return;
  }
  console.error('Unexpected error:', err);
  res.status(500).json({ error: 'Something went wrong' });
}
