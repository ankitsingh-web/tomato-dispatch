import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { checkTransition, type Order } from '../src/modules/orders/model.ts';
import { verifySignature } from '../src/modules/payments/webhook.ts';

test('order transitions enforce payment, sequence and assigned rider',()=>{
  const order={customer_id:'c',restaurant_id:'r',rider_id:null,status:'PLACED',payment_status:'PENDING'} as Order;
  const restaurant={id:'r',role:'restaurant'} as const;
  assert.throws(()=>checkTransition(order,'ACCEPTED',restaurant),/Payment/);
  assert.doesNotThrow(()=>checkTransition({...order,payment_status:'PAID'},'ACCEPTED',restaurant));
  assert.throws(()=>checkTransition(order,'READY',restaurant),/Invalid order transition/);
  assert.throws(()=>checkTransition({...order,status:'READY'},'PICKED_UP',restaurant),/no assigned rider/);
  assert.doesNotThrow(()=>checkTransition({...order,status:'READY',rider_id:'u'},'PICKED_UP',{id:'u',role:'rider'}));
});
test('signature validates exact bytes, timestamp and secret',()=>{
  const body=Buffer.from('{"id":"test"}'),t=Math.floor(Date.now()/1000),secret='test-only-secret';
  const signature='t='+t+',v1='+createHmac('sha256',secret).update(t+'.').update(body).digest('hex');
  assert.doesNotThrow(()=>verifySignature(body,signature,secret));
  assert.throws(()=>verifySignature(Buffer.from('{"id":"changed"}'),signature,secret),/Invalid/);
  assert.throws(()=>verifySignature(body,signature,secret,(t+301)*1000),/expired/);
});
