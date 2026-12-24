import { env } from './config/env.ts';
import { createApp } from './app.ts';

const server = createApp().listen(env.PORT, () => {
  console.log('API listening on port', env.PORT);
});
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => server.close());
}
