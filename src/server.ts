import { env } from './config/env.ts';
import { createApp } from './app.ts';

import { migrate } from './infrastructure/migrate.ts';
import { db } from './infrastructure/db.ts';

import { startDispatcher } from './workers/dispatch.ts';
import { closeRedis } from './infrastructure/redis.ts';

await migrate();
const stopDispatcher = await startDispatcher();
const server = createApp().listen(env.PORT, () => {
  console.log('API listening on port', env.PORT);
});
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => { server.close(() => { void (async()=>{await stopDispatcher();await closeRedis();await db.end()})() }); });
}
