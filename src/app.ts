import express from 'express';
import { errorHandler, notFound } from './middleware/errors.ts';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '128kb' }));
  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
