import http from 'http';
import { app } from './app';
import { env } from './config/env';
import { ensureBucket } from './services/storage';
import { initSocket } from './sockets';
import { startMatchmaker } from './services/matchmaking';
import { startExpiryWorker } from './services/roomExpiry';
import { startOutboxRelay } from './services/outboxRelay';

async function main() {
  await ensureBucket();
  const server = http.createServer(app);
  initSocket(server);
  startMatchmaker();
  startExpiryWorker();
  startOutboxRelay();
  server.listen(env.port, () => {
    console.log('Voxora API listening on port ' + env.port);
  });
}

main().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
