const isLocalHost =
  typeof window !== 'undefined' &&
  (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');

const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:5173';

export const config = {
  apiUrl:
    (import.meta.env.VITE_API_URL as string | undefined) ||
    (isLocalHost ? 'http://localhost:4000' : origin),
  aiApiUrl:
    (import.meta.env.VITE_AI_API_URL as string | undefined) ||
    (isLocalHost ? 'http://localhost:8000' : `${origin}/ai-api`),
  socketUrl:
    (import.meta.env.VITE_SOCKET_URL as string | undefined) ||
    (isLocalHost ? 'http://localhost:4000' : origin),
  tokenKey: 'voxora_jwt_token',
};
