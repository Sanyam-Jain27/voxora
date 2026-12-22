import { startAiWorker, WORKER_ID } from './services/aiWorker';
import { pool } from './db/pool';

async function main() {
  const stop = await startAiWorker();
  console.log('Voxora AI worker started (' + WORKER_ID + ')');

  const shutdown = async (signal: string) => {
    console.log('Received ' + signal + ', shutting down...');
    try {
      await stop();
    } catch (err) {
      console.error('Error while stopping:', err);
    }
    await pool.end();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Worker failed to start:', err);
  process.exit(1);
});
