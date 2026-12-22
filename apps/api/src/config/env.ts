import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error('Missing required environment variable: ' + name);
  }
  return value;
}

export const env = {
  port: Number(process.env.PORT || 4000),
  nodeEnv: process.env.NODE_ENV || 'development',
  corsOrigin: process.env.CORS_ORIGIN || '*',
  jwtSecret: required('JWT_SECRET'),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  databaseUrl: required('DATABASE_URL'),
  redisUrl: required('REDIS_URL'),
  llm: {
    primary: (process.env.LLM_PRIMARY || 'gemini').toLowerCase(),
    geminiApiKey: process.env.GEMINI_API_KEY || '',
    geminiModel: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
    groqApiKey: process.env.GROQ_API_KEY || '',
    groqModel: process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
    groqReasoningEffort: process.env.GROQ_REASONING_EFFORT ?? 'low',
    geminiThinkingLevel: process.env.GEMINI_THINKING_LEVEL ?? 'low',
    timeoutMs: Number(process.env.LLM_TIMEOUT_MS || 90000),
  },
  kafka: {
    brokers: (process.env.KAFKA_BROKERS || 'localhost:9092').split(',').map((b) => b.trim()).filter(Boolean),
    clientId: process.env.KAFKA_CLIENT_ID || 'voxora-api',
    topicFinalized: process.env.KAFKA_TOPIC_FINALIZED || 'voxora.transcript.finalized',
    topicDlq: process.env.KAFKA_TOPIC_DLQ || 'voxora.transcript.dlq',
    groupId: process.env.KAFKA_GROUP_ID || 'voxora-ai-workers',
  },
  s3: {
    endpoint: required('S3_ENDPOINT'),
    region: process.env.S3_REGION || 'us-east-1',
    bucket: required('S3_BUCKET'),
    accessKeyId: required('S3_ACCESS_KEY_ID'),
    secretAccessKey: required('S3_SECRET_ACCESS_KEY'),
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
    autoCreateBucket: process.env.S3_AUTO_CREATE_BUCKET === 'true',
  },
};
