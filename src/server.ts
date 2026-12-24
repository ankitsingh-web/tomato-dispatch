import { env } from './config/env.ts';
import { createApp } from './app.ts';

import { migrate } from './infrastructure/migrate.ts';
import { db } from './infrastructure/db.ts';

import { startDispatcher } from './workers/dispatch.ts';
import { closeRedis } from './infrastructure/redis.ts';

import { startTrackingEvents } from './modules/tracking/events.ts';

await migrate();
const stopTracking=await startTrackingEvents();
const stopDispatcher = await startDispatcher();
const server = createApp().listen(env.PORT, () => {
  console.log('API listening on port', env.PORT);
});
let stopping=false;
async function shutdown(){
  if(stopping)return;
  stopping=true;
  const timeout=setTimeout(()=>server.closeAllConnections(),5000);
  timeout.unref();
  await new Promise<void>(resolve=>server.close(()=>resolve()));
  clearTimeout(timeout);
  await stopDispatcher();
  await stopTracking();
  await closeRedis();
  await db.end();
}
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => void shutdown().catch(err=>{console.error('Shutdown failed',err);process.exitCode=1}));
}
