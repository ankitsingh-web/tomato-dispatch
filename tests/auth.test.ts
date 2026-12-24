import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';

process.env.DATABASE_URL ??= 'postgresql://tomato:tomato@localhost:5432/tomato';
process.env.REDIS_URL ??= 'redis://localhost:6379';
process.env.JWT_SECRET ??= 'test-secret-only-at-least-32-characters';
process.env.PAYMENT_WEBHOOK_SECRET ??= 'test-payment-secret';
process.env.ENABLE_EVAL_ACTORS = 'true';
const { issueToken } = await import('../src/modules/auth/auth.ts');
const { default: jwt } = await import('jsonwebtoken');
test('JWT carries actor subject, role and expiry', () => {
  const id = randomUUID();
  const token = issueToken({id,role:'rider'});
  const claims = jwt.verify(token,process.env.JWT_SECRET!,{issuer:'tomato-dispatch'}) as import('jsonwebtoken').JwtPayload;
  assert.equal(claims.sub,id);
  assert.equal(claims.role,'rider');
  assert(claims.exp! > Date.now()/1000);
});

test('eval provisioning creates actors and JWTs', {skip: process.env.RUN_DB_TESTS !== 'true'}, async () => {
  const { migrate } = await import('../src/infrastructure/migrate.ts');
  const { db } = await import('../src/infrastructure/db.ts');
  const { createApp } = await import('../src/app.ts');
  await migrate();
  const server = createApp().listen(0);
  await once(server,'listening');
  try {
    const address = server.address();
    assert(address && typeof address !== 'string');
    const response = await fetch('http://127.0.0.1:' + address.port + '/api/eval/actors',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({riders:2,restaurants:1,customers:1,near:{lat:28.6,lng:77.2},rider_capacity:2})
    });
    assert.equal(response.status,200,await response.clone().text());
    const data = await response.json();
    assert.equal(data.riders.length,2);
    assert.equal(data.riders[0].capacity,2);
    assert.equal(data.restaurants.length,1);
    assert.equal(data.customers.length,1);
    const ids = data.riders.map((r: {id:string})=>r.id);
    const result = await db.query('SELECT * FROM riders WHERE id=ANY($1::uuid[])',[ids]);
    assert.equal(result.rowCount,2);
    assert(result.rows.every(r=>r.capacity===2 && r.active_load===0));
  } finally {
    server.close();
    await db.end();
  }
});
