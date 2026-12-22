import { Kafka, Partitioners, Producer, Consumer, logLevel } from 'kafkajs';
import { env } from '../config/env';

export const kafka = new Kafka({
  clientId: env.kafka.clientId,
  brokers: env.kafka.brokers,
  logLevel: logLevel.WARN,
  retry: { initialRetryTime: 300, retries: 8 },
});

let producer: Producer | null = null;

// One shared producer for the whole process, created the first time it is needed.
export async function getProducer(): Promise<Producer> {
  if (producer) return producer;
  const p = kafka.producer({
    createPartitioner: Partitioners.DefaultPartitioner,
    allowAutoTopicCreation: false,
    idempotent: false,
    maxInFlightRequests: 1,
  });
  await p.connect();
  producer = p;
  return p;
}

export async function disconnectProducer(): Promise<void> {
  if (!producer) return;
  const p = producer;
  producer = null;
  await p.disconnect();
}

export function createConsumer(groupId: string = env.kafka.groupId): Consumer {
  return kafka.consumer({ groupId, sessionTimeout: 60000, heartbeatInterval: 3000 });
}

// Creates our two topics if they are missing. Safe to call every time the app starts.
export async function ensureTopics(): Promise<void> {
  const admin = kafka.admin();
  await admin.connect();
  try {
    const existing = new Set(await admin.listTopics());
    const wanted = [
      { topic: env.kafka.topicFinalized, numPartitions: 3, replicationFactor: 1 },
      { topic: env.kafka.topicDlq, numPartitions: 1, replicationFactor: 1 },
    ].filter((t) => !existing.has(t.topic));
    if (wanted.length > 0) {
      await admin.createTopics({ waitForLeaders: true, topics: wanted });
    }
  } finally {
    await admin.disconnect();
  }
}
