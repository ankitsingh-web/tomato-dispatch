import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { env } from '../config/env.ts';
import { db, transaction } from '../infrastructure/db.ts';
import { dispatchOrder, expireOffer } from '../modules/dispatch/service.ts';
import { removeOffline } from '../modules/riders/location.ts';

export async function startDispatcher() {
  const connection = new Redis(env.REDIS_URL,{maxRetriesPerRequest:null});
  const queue = new Queue('tomato-dispatch',{connection,defaultJobOptions:{attempts:5,backoff:{type:'exponential',delay:500},removeOnComplete:{age:3600,count:10000},removeOnFail:{age:86400,count:10000}}});
  const worker = new Worker('tomato-dispatch',async job=>{
    const id=job.data.entityId as string;
    if(job.name==='dispatch')await dispatchOrder(id);
    else if(job.name==='expire')await expireOffer(id);
    else throw new Error('Unknown dispatch job');
  },{connection,concurrency:16});
  worker.on('error',err=>console.error('Dispatch worker error',err));
  worker.on('failed',(job,err)=>console.error('Dispatch job failed',job?.id,err.message));
  await queue.waitUntilReady();
  await worker.waitUntilReady();
  let busy=false;
  const publish=async()=>{
    if(busy)return;
    busy=true;
    try {
      await transaction(async client=>{
        const {rows}=await client.query<{id:string;kind:string;entity_id:string;run_at:Date}>(`SELECT id,kind,entity_id,run_at FROM outbox
          WHERE published_at IS NULL AND run_at<=now()+interval '1 minute'
          ORDER BY run_at LIMIT 100 FOR UPDATE SKIP LOCKED`);
        if(rows.length){
          await queue.addBulk(rows.map(event=>({name:event.kind,data:{entityId:event.entity_id},opts:{jobId:event.id,delay:Math.max(0,event.run_at.getTime()-Date.now())}})));
          await client.query('UPDATE outbox SET published_at=now() WHERE id=ANY($1::uuid[])',[rows.map(event=>event.id)]);
        }
      });
    } catch(err){console.error('Outbox publication failed',err)}
    finally{busy=false}
  };
  const timer=setInterval(()=>void publish(),250);
  const cleanup=setInterval(()=>void removeOffline().catch(err=>console.error('Offline cleanup failed',err)),15000);
  // Repair stranded READY orders after queue job retry exhaustion or Redis restart.
  const reconcile=setInterval(()=>void db.query(`INSERT INTO outbox(id,kind,entity_id)
    SELECT gen_random_uuid(),'dispatch',o.id FROM orders o WHERE o.status='READY' AND o.rider_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM rider_offers f WHERE f.order_id=o.id AND f.status='PENDING')
    AND NOT EXISTS (SELECT 1 FROM outbox b WHERE b.entity_id=o.id AND b.kind='dispatch'
      AND (b.published_at IS NULL OR b.published_at>now()-interval '15 seconds')) LIMIT 500`)
    .then(()=>db.query(`INSERT INTO outbox(id,kind,entity_id)
      SELECT gen_random_uuid(),'expire',f.id FROM rider_offers f WHERE f.status='PENDING' AND f.expires_at<=now()
      AND NOT EXISTS (SELECT 1 FROM outbox b WHERE b.entity_id=f.id AND b.kind='expire'
        AND (b.published_at IS NULL OR b.published_at>now()-interval '15 seconds')) LIMIT 500`))
    .catch(err=>console.error('Dispatch reconciliation failed',err)),15000);
  const prune=setInterval(()=>void db.query("DELETE FROM outbox WHERE id IN (SELECT id FROM outbox WHERE published_at<now()-interval '1 day' ORDER BY published_at LIMIT 1000)").catch(err=>console.error('Outbox pruning failed',err)),60000);
  void publish();
  return async()=>{
    clearInterval(timer);clearInterval(cleanup);clearInterval(reconcile);clearInterval(prune);
    while(busy)await new Promise(resolve=>setTimeout(resolve,30));
    await worker.close();await queue.close();await connection.quit();
  };
}
