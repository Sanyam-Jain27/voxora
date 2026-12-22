import { env } from '../../config/env';

// These tests delete rooms and reset ratings of the seed users.
// They must never run against a real database.
const local = /@(localhost|127\.0\.0\.1)(:|\/)/.test(env.databaseUrl);
if (env.nodeEnv === 'production' || !local) {
  console.error(
    'Refusing to run: these tests delete rooms and change ratings. ' +
      'They only run against a local development database (NODE_ENV not production, DATABASE_URL on localhost).'
  );
  process.exit(1);
}
