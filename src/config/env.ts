import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().url().optional(),
  NEON_DATABASE_URL: z.string().url().optional(),
  NEON_DATABASE_URL_UNPOOLED: z.string().url().optional(),
  REDIS_URL: z.string().url(),
  JWT_SECRET: z.string().min(32),
  PAYMENT_WEBHOOK_SECRET: z.string().min(16),
  ENABLE_EVAL_ACTORS: z.enum(['true', 'false']).default('false').transform(v => v === 'true'),
  DISPATCH_RADIUS_KM: z.coerce.number().positive().default(10),
  OFFER_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(30),
  RIDER_OFFLINE_SECONDS: z.coerce.number().int().positive().default(60),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().optional()
}).superRefine((config, ctx) => {
  if (!config.DATABASE_URL && !config.NEON_DATABASE_URL) {
    ctx.addIssue({ code: 'custom', path: ['DATABASE_URL'], message: 'Configure PostgreSQL with DATABASE_URL or NEON_DATABASE_URL' });
  }
  if (Boolean(config.NEON_DATABASE_URL) !== Boolean(config.NEON_DATABASE_URL_UNPOOLED)) {
    ctx.addIssue({ code: 'custom', path: ['NEON_DATABASE_URL_UNPOOLED'], message: 'Set both Neon connection URLs together' });
  }
}).transform(config => ({
  ...config,
  DATABASE_URL: (config.NEON_DATABASE_URL ?? config.DATABASE_URL)!
}));

export const env = schema.parse(process.env);
