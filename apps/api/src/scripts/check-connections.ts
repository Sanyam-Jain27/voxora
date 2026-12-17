import { pool } from '../db/pool';
import { redis } from '../db/redis';
import { ensureBucket, putJson, getText, deleteObject } from '../services/storage';

async function main() {
  const pg = await pool.query('SELECT 1 AS ok');
  console.log('Postgres OK:', pg.rows[0].ok === 1);

  const pong = await redis.ping();
  console.log('Redis OK:', pong);

  await ensureBucket();
  const key = 'healthcheck/ping.json';
  await putJson(key, { hello: 'voxora' });
  const text = await getText(key);
  console.log('Storage OK:', JSON.parse(text).hello === 'voxora');
  await deleteObject(key);
}

main()
  .then(async () => {
    console.log('All connections working');
    await pool.end();
    await redis.quit();
  })
  .catch(async (err) => {
    console.error('Connection check failed:', err);
    await pool.end();
    redis.disconnect();
    process.exit(1);
  });
