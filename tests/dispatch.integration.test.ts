import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac,randomUUID } from 'node:crypto';
import { once } from 'node:events';

process.env.DATABASE_URL ??= 'postgresql://tomato:tomato@localhost:5432/tomato';
process.env.REDIS_URL ??= 'redis://localhost:6379';
process.env.JWT_SECRET ??= 'test-secret-only-at-least-32-characters';
process.env.PAYMENT_WEBHOOK_SECRET ??= 'test-payment-secret';
process.env.ENABLE_EVAL_ACTORS='true';
process.env.OFFER_TIMEOUT_SECONDS='3';
const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
type Actor={id:string;token:string;capacity?:number};
type Offer={offer_id:string;order_id:string};
async function until<T>(check:()=>Promise<T|undefined>,timeout=15000){
  const end=Date.now()+timeout;
  while(Date.now()<end){const value=await check();if(value!==undefined)return value;await wait(100)}
  throw new Error('Timed out waiting for condition');
}

test('parallel dispatch, payment, tracking and offer timeout', {skip:process.env.RUN_INTEGRATION_TESTS!=='true',timeout:60000}, async()=>{
  const {db}=await import('../src/infrastructure/db.ts');
  const {migrate}=await import('../src/infrastructure/migrate.ts');
  const {closeRedis}=await import('../src/infrastructure/redis.ts');
  const {startDispatcher}=await import('../src/workers/dispatch.ts');
  const {startTrackingEvents}=await import('../src/modules/tracking/events.ts');
  const {createApp}=await import('../src/app.ts');
  await migrate();
  const stopDispatcher=await startDispatcher(),stopTracking=await startTrackingEvents();
  const server=createApp().listen(0);
  await once(server,'listening');
  const address=server.address();assert(address&&typeof address!=='string');
  const base='http://127.0.0.1:'+address.port;
  const call=async(path:string,method='GET',token?:string,body?:unknown,headers:Record<string,string>={})=>{
    const response=await fetch(base+path,{method,headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body!==undefined?{'Content-Type':'application/json'}:{}),...headers},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:response.status,body:await response.json()};
  };
  const provision=async(riders:number,capacity:number,near={lat:28.6,lng:77.2})=>{
    const result=await call('/api/eval/actors','POST',undefined,{riders,restaurants:1,customers:1,near,rider_capacity:capacity});
    assert.equal(result.status,200,JSON.stringify(result.body));
    return result.body as {riders:Actor[];restaurants:Actor[];customers:Actor[]};
  };
  try{
    const actors=await provision(2,1);
    const [r1,r2]=actors.riders,[restaurant]=actors.restaurants,[customer]=actors.customers;
    for(const [r,lng] of [[r1,77.2001],[r2,77.201]] as const)
      assert.equal((await call('/api/riders/'+r.id+'/location','POST',r.token,{lat:28.6,lng})).status,200);
    const payload={restaurant_id:restaurant.id,total:99,delivery_location:{lat:28.62,lng:77.21}};
    const key=randomUUID();
    const retries=await Promise.all(Array.from({length:12},()=>call('/api/orders','POST',customer.token,payload,{'Idempotency-Key':key})));
    assert(retries.every(r=>r.status===201||r.status===200),JSON.stringify(retries));
    assert.equal(new Set(retries.map(r=>r.body.id)).size,1);
    assert.equal(retries.filter(r=>r.status===201).length,1);
    const id=retries[0].body.id as string;
    const conflict=await call('/api/orders','POST',customer.token,{...payload,total:100},{'Idempotency-Key':key});
    assert.equal(conflict.status,409);
    const status=async(orderId:string,actor:Actor,value:string)=>call('/api/orders/'+orderId+'/status','POST',actor.token,{status:value});
    assert.equal((await status(id,restaurant,'ACCEPTED')).status,409);
    const event={id:randomUUID(),type:'payment.succeeded',data:{order_id:id,amount:99}};
    const t=Math.floor(Date.now()/1000),raw=JSON.stringify(event);
    const sig='t='+t+',v1='+createHmac('sha256',process.env.PAYMENT_WEBHOOK_SECRET!).update(t+'.'+raw).digest('hex');
    assert.equal((await call('/api/payments/webhook','POST',undefined,event,{'X-Signature':'t='+t+',v1='+'0'.repeat(64)})).status,401);
    assert.equal((await call('/api/payments/webhook','POST',undefined,event,{'X-Signature':sig})).status,200);
    assert.equal((await call('/api/payments/webhook','POST',undefined,event,{'X-Signature':sig})).status,409);
    assert.equal((await status(id,restaurant,'ACCEPTED')).status,200);
    assert.equal((await status(id,restaurant,'READY')).status,200);
    const offers=async(r:Actor)=>(await call('/api/riders/'+r.id+'/offers','GET',r.token)).body.offers as Offer[];
    const first=await until(async()=> (await offers(r1)).find(o=>o.order_id===id));
    assert.equal((await offers(r2)).length,0);
    // Let the nearest rider time out; the next nearest should get the offer.
    const second=await until(async()=> (await offers(r2)).find(o=>o.order_id===id));
    const accept=(r:Actor,o:Offer)=>call('/api/riders/'+r.id+'/offers/'+o.offer_id+'/accept','POST',r.token,{});
    assert.equal((await accept(r1,first)).status,409);
    const accepted=await Promise.all(Array.from({length:10},()=>accept(r2,second)));
    assert(accepted.every(r=>r.status===200),JSON.stringify(accepted));
    const assigned=await call('/api/orders/'+id,'GET',customer.token);
    assert.equal(assigned.body.rider_id,r2.id);
    const load=await db.query('SELECT active_load,reserved_load FROM riders WHERE id=$1',[r2.id]);
    assert.deepEqual(load.rows[0],{active_load:1,reserved_load:0});
    assert.equal((await status(id,r1,'PICKED_UP')).status,403);
    assert.equal((await status(id,r2,'PICKED_UP')).status,200);
    const controller=new AbortController();
    const stream=await fetch(base+'/api/orders/'+id+'/track',{headers:{Authorization:'Bearer '+customer.token},signal:controller.signal});
    assert.equal(stream.status,200);
    const reader=stream.body!.getReader();
    try{
      const firstEvent=new TextDecoder().decode((await reader.read()).value);
      assert(firstEvent.includes('PICKED_UP')&&firstEvent.includes('eta_seconds'));
      await call('/api/riders/'+r2.id+'/location','POST',r2.token,{lat:28.61,lng:77.205});
      const updated=new TextDecoder().decode((await reader.read()).value);
      assert(updated.includes('28.61'));
    } finally { controller.abort(); await reader.cancel().catch(()=>{}) }
    const support=await call('/api/support/ask','POST',customer.token,{order_id:id,question:'Where is my order?'});
    assert.equal(support.status,200);
    assert.equal(support.body.order.status,'PICKED_UP');
    assert.equal((await status(id,r2,'DELIVERED')).status,200);
    assert.equal((await db.query('SELECT active_load FROM riders WHERE id=$1',[r2.id])).rows[0].active_load,0);

    // Deliberately race multiple READY orders against a single remaining slot.
    const isolated=await provision(1,1,{lat:19.08,lng:72.87});
    const rider=isolated.riders[0],rest=isolated.restaurants[0],cust=isolated.customers[0];
    await call('/api/riders/'+rider.id+'/location','POST',rider.token,{lat:19.08,lng:72.87});
    const ids=await Promise.all(Array.from({length:8},async()=>{
      const created=await call('/api/orders','POST',cust.token,{restaurant_id:rest.id,total:10},{'Idempotency-Key':randomUUID()});
      assert.equal(created.status,201,JSON.stringify(created.body));
      const orderId=created.body.id as string;
      const body={id:randomUUID(),type:'payment.succeeded',data:{order_id:orderId,amount:10}};
      const stamp=Math.floor(Date.now()/1000);
      const sign='t='+stamp+',v1='+createHmac('sha256',process.env.PAYMENT_WEBHOOK_SECRET!).update(stamp+'.'+JSON.stringify(body)).digest('hex');
      assert.equal((await call('/api/payments/webhook','POST',undefined,body,{'X-Signature':sign})).status,200);
      assert.equal((await status(orderId,rest,'ACCEPTED')).status,200);
      assert.equal((await status(orderId,rest,'READY')).status,200);
      return orderId;
    }));
    const pending=await until(async()=> (await offers(rider))[0]);
    await accept(rider,pending);
    await wait(500);
    const counts=await db.query('SELECT active_load,reserved_load FROM riders WHERE id=$1',[rider.id]);
    assert.equal(counts.rows[0].active_load+counts.rows[0].reserved_load,1);
    const assignments=await db.query("SELECT id FROM orders WHERE id=ANY($1::uuid[]) AND rider_id=$2",[ids,rider.id]);
    assert.equal(assignments.rowCount,1);
    for(const orderId of ids)await status(orderId,rest,'CANCELLED');
  }finally{
    server.closeAllConnections();
    server.close();
    await stopDispatcher();await stopTracking();await closeRedis();await db.end();
  }
});
