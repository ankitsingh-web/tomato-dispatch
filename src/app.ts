import express from 'express';
import swaggerUi from 'swagger-ui-express';
import { openapi } from './shared/openapi.ts';
import { trackingRouter } from './modules/tracking/router.ts';
import { supportRouter } from './modules/support/router.ts';
import { ridersRouter } from './modules/riders/router.ts';
import { ordersRouter } from './modules/orders/router.ts';
import { paymentRouter } from './modules/payments/router.ts';
import { authRouter } from './modules/auth/router.ts';
import { evalRouter } from './modules/eval/router.ts';
import { errorHandler, notFound } from './middleware/errors.ts';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.get('/', (_req, res) => res.redirect('/docs/'));
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapi));
  app.get('/openapi.json', (_req,res)=>res.json(openapi));
  app.use('/api/payments', paymentRouter);
  app.use(express.json({ limit: '128kb' }));
  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.use('/api/auth', authRouter);
  app.use('/api/eval', evalRouter);
  app.use('/api/orders', trackingRouter);
  app.use('/api/orders', ordersRouter);
  app.use('/api/support', supportRouter);
  app.use('/api/riders', ridersRouter);
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
