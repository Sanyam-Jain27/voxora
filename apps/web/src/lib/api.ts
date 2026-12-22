import { config } from './config';

export class ApiError extends Error {
  status: number;
  retryAfterSeconds?: number;
  details?: unknown;

  constructor(status: number, message: string, retryAfterSeconds?: number, details?: unknown) {
    super(message);
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
    this.details = details;
  }
}

export function getStoredToken(): string | null {
  try {
    return localStorage.getItem(config.tokenKey);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(config.tokenKey, token);
    else localStorage.removeItem(config.tokenKey);
  } catch {
    // ignore storage failures
  }
}

async function request<T>(
  baseUrl: string,
  path: string,
  options: RequestInit = {},
  withAuth = true
): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (withAuth) {
    const token = getStoredToken();
    if (token) headers.set('Authorization', `Bearer ${token}`);
  }

  let res: Response;
  try {
    res = await fetch(`${baseUrl}${path}`, { ...options, headers });
  } catch {
    throw new ApiError(0, `Unable to reach server at ${baseUrl}. Make sure the backend is running.`);
  }

  const text = await res.text();
  let data: any = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!res.ok) {
    const retryAfter =
      Number(res.headers.get('Retry-After')) ||
      (typeof data?.retryAfterSeconds === 'number' ? data.retryAfterSeconds : undefined);
    const msg =
      data?.error || data?.detail || res.statusText || `Request failed (${res.status})`;
    throw new ApiError(res.status, msg, retryAfter, data?.details);
  }
  return data as T;
}

/** Part 1 API (Node/Express — Auth, Topics, Rooms, Matchmaking) */
export const coreApi = {
  get: <T>(path: string, withAuth = true) => request<T>(config.apiUrl, path, { method: 'GET' }, withAuth),
  post: <T>(path: string, body?: unknown, withAuth = true) =>
    request<T>(
      config.apiUrl,
      path,
      { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) },
      withAuth
    ),
  del: <T>(path: string) => request<T>(config.apiUrl, path, { method: 'DELETE' }, true),
};

/** Part 2 API (Python FastAPI — Reports, MCQs, Revision Notes, Personal Notes, Progress, Ops) */
export const aiApi = {
  get: <T>(path: string, withAuth = true) => request<T>(config.aiApiUrl, path, { method: 'GET' }, withAuth),
  post: <T>(path: string, body?: unknown, withAuth = true) =>
    request<T>(
      config.aiApiUrl,
      path,
      { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) },
      withAuth
    ),
  put: <T>(path: string, body?: unknown, withAuth = true) =>
    request<T>(
      config.aiApiUrl,
      path,
      { method: 'PUT', body: body === undefined ? undefined : JSON.stringify(body) },
      withAuth
    ),
  del: <T>(path: string, withAuth = true) =>
    request<T>(config.aiApiUrl, path, { method: 'DELETE' }, withAuth),
};
