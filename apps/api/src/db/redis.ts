import Redis from 'ioredis';
import { env } from '../config/env';

export const redis = new Redis(env.redisUrl);

redis.on('error', (err) => {
  console.error('Redis error:', err.message);
});
