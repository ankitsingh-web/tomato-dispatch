import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
process.env.DATABASE_URL ??= 'postgresql://localhost/tomato';
process.env.REDIS_URL ??= 'redis://localhost:6379';
process.env.JWT_SECRET ??= 'test-secret-only-at-least-32-characters';
process.env.PAYMENT_WEBHOOK_SECRET ??= 'test-payment-secret';
const { createApp } = await import('../src/app.ts');

test('health and unknown endpoints use the expected response format', async () => {
  const server = createApp().listen(0);
  await once(server, 'listening');
  try {
    const address = server.address();
    assert(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port;
    const health = await fetch(base + '/health');
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: 'ok' });
    const root = await fetch(base + '/', { redirect: 'manual' });
    assert.equal(root.status, 302);
    assert.equal(root.headers.get('location'), '/docs/');
    const docs = await fetch(base + '/docs');
    assert.equal(docs.status, 200);
    const spec = await (await fetch(base + '/openapi.json')).json();
    assert(spec.paths['/api/orders/{id}/track']);
    const missing = await fetch(base + '/missing');
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: { code: 'NOT_FOUND', message: 'Endpoint not found' } });
  } finally {
    server.close();
  }
});
