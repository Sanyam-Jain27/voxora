import { kafka, ensureTopics, getProducer, disconnectProducer } from '../services/kafka';
import { env } from '../config/env';

async function main() {
  await ensureTopics();

  const admin = kafka.admin();
  await admin.connect();

  const topics = await admin.listTopics();
  console.log('Topic ' + env.kafka.topicFinalized + ' exists:', topics.includes(env.kafka.topicFinalized));
  console.log('Topic ' + env.kafka.topicDlq + ' exists:', topics.includes(env.kafka.topicDlq));
  const meta = await admin.fetchTopicMetadata({ topics: [env.kafka.topicFinalized] });
  console.log('Finalized topic partitions:', meta.topics[0].partitions.length);

  // A throwaway topic, so no test data lands in our real topics.
  const scratch = 'voxora.scratch.' + Date.now();
  await admin.createTopics({
    waitForLeaders: true,
    topics: [{ topic: scratch, numPartitions: 3, replicationFactor: 1 }],
  });

  const producer = await getProducer();
  const consumer = kafka.consumer({ groupId: 'voxora-check-' + Date.now() });
  await consumer.connect();
  await consumer.subscribe({ topic: scratch, fromBeginning: true });

  const received = new Promise<{ key: string | null; value: string | null }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out waiting for the message')), 20000);
    consumer
      .run({
        eachMessage: async ({ message }) => {
          clearTimeout(timer);
          resolve({
            key: message.key ? message.key.toString() : null,
            value: message.value ? message.value.toString() : null,
          });
        },
      })
      .catch(reject);
  });

  await producer.send({
    topic: scratch,
    messages: [{ key: 'room-1', value: JSON.stringify({ hello: 'voxora' }) }],
  });
  const msg = await received;
  console.log('Round trip OK (send, then receive):', msg.key === 'room-1' && msg.value === '{"hello":"voxora"}');

  const sent = await producer.send({
    topic: scratch,
    messages: Array.from({ length: 6 }, (_, i) => ({ key: 'room-A', value: 'message ' + i })),
  });
  const partitions = new Set(sent.map((r) => r.partition));
  console.log('Same key always lands in one partition:', partitions.size === 1);

  await consumer.disconnect();
  await admin.deleteTopics({ topics: [scratch] });
  await admin.disconnect();
  await disconnectProducer();
}

main()
  .then(() => {
    console.log('Kafka is working');
    process.exit(0);
  })
  .catch((err) => {
    console.error('Kafka check failed:', err);
    process.exit(1);
  });
