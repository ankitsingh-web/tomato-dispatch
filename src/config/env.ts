import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  JWT_SECRET: z.string().min(32),
  PAYMENT_WEBHOOK_SECRET: z.string().min(16),
  ENABLE_EVAL_ACTORS: z.enum(['true', 'false']).default('false').transform(v => v === 'true'),
  DISPATCH_RADIUS_KM: z.coerce.number().positive().default(10),
  OFFER_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(30),
  RIDER_OFFLINE_SECONDS: z.coerce.number().int().positive().default(60),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().optional()
});

export const env = schema.parse(process.env);
