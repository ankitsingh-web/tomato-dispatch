import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const original = 'postgresql://localhost/original';
const pooled = 'postgresql://example-pooler.invalid/neondb?sslmode=require';
const direct = 'postgresql://example.invalid/neondb?sslmode=require';

function readConfig(values: Record<string, string>) {
  const childEnv = { ...process.env };
  delete childEnv.DATABASE_URL;
  delete childEnv.NEON_DATABASE_URL;
  delete childEnv.NEON_DATABASE_URL_UNPOOLED;
  return spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { env } from './src/config/env.ts';
    console.log(JSON.stringify({ database: env.DATABASE_URL, migration: env.NEON_DATABASE_URL_UNPOOLED }));
  `], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...childEnv,
      REDIS_URL: 'redis://localhost:6379',
      JWT_SECRET: 'config-test-secret-at-least-32-characters',
      PAYMENT_WEBHOOK_SECRET: 'config-test-webhook-secret',
      ...values
    },
    encoding: 'utf8'
  });
}

test('original database configuration remains supported', () => {
  const result = readConfig({ DATABASE_URL: original });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { database: original });
});

test('Neon pair overrides the original URL and works without it', () => {
  const neon = { NEON_DATABASE_URL: pooled, NEON_DATABASE_URL_UNPOOLED: direct };
  for (const values of [neon, { DATABASE_URL: original, ...neon }]) {
    const result = readConfig(values);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { database: pooled, migration: direct });
  }
});

test('partial or missing database configuration is rejected', () => {
  for (const values of [{}, { DATABASE_URL: original, NEON_DATABASE_URL: pooled }, { DATABASE_URL: original, NEON_DATABASE_URL_UNPOOLED: direct }]) {
    const result = readConfig(values as Record<string, string>);
    assert.notEqual(result.status, 0);
  }
});
