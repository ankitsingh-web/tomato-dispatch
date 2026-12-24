import { randomUUID } from 'node:crypto';
import { notifyOrder } from '../tracking/events.ts';
import type { PoolClient } from 'pg';
import { env } from '../../config/env.ts';
import { db, one, transaction } from '../../infrastructure/db.ts';
import { ApiError } from '../../middleware/errors.ts';
import { nearby, getLocation } from '../riders/location.ts';
import { publicOrder, type Order } from '../orders/model.ts';

type Offer={id:string;order_id:string;rider_id:string;status:'PENDING'|'ACCEPTED'|'EXPIRED'|'CANCELLED';expires_at:Date};
export async function enqueue(client:PoolClient,kind:'dispatch'|'expire',entityId:string,delayMs=0) {
  await client.query('INSERT INTO outbox(id,kind,entity_id,run_at) VALUES($1,$2,$3,clock_timestamp()+$4*interval \'1 millisecond\')',
    [randomUUID(),kind,entityId,delayMs]);
}

export async function dispatchOrder(id:string) {
  const hint=await one<Order>(db,'SELECT * FROM orders WHERE id=$1',[id]);
  if(!hint||hint.status!=='READY'||hint.rider_id)return;
  const candidates=await nearby({lat:hint.pickup_lat,lng:hint.pickup_lng});
  await transaction(async client=>{
    const order=await one<Order>(client,'SELECT * FROM orders WHERE id=$1 FOR UPDATE',[id]);
    if(!order||order.status!=='READY'||order.rider_id)return;
    const pending=await one<Offer>(client,"SELECT * FROM rider_offers WHERE order_id=$1 AND status='PENDING'",[id]);
    if(pending)return;
    const seen=new Set((await client.query<{rider_id:string}>(
      "SELECT rider_id FROM rider_offers WHERE order_id=$1 AND status='EXPIRED' AND resolved_at > now()-interval '60 seconds'",[id])).rows.map(r=>r.rider_id));
    const available=new Set((await client.query<{id:string}>('SELECT id FROM riders WHERE id=ANY($1::uuid[]) AND active_load+reserved_load<capacity',[candidates])).rows.map(r=>r.id));
    for(const rider of candidates){
      if(!available.has(rider))continue;
      if(seen.has(rider))continue;
      if(!await getLocation(rider))continue;
      const reservation=await client.query('UPDATE riders SET reserved_load=reserved_load+1 WHERE id=$1 AND active_load+reserved_load<capacity RETURNING id',[rider]);
      if(!reservation.rowCount)continue;
      const offerId=randomUUID();
      await client.query("INSERT INTO rider_offers(id,order_id,rider_id,expires_at) VALUES($1,$2,$3,clock_timestamp()+$4*interval '1 second')",[offerId,id,rider,env.OFFER_TIMEOUT_SECONDS]);
      await enqueue(client,'expire',offerId,env.OFFER_TIMEOUT_SECONDS*1000);
      return;
    }
    await enqueue(client,'dispatch',id,2000);
  });
}
export async function expireOffer(id:string) {
  const hint=await one<Offer>(db,'SELECT * FROM rider_offers WHERE id=$1',[id]);
  if(!hint)return;
  await transaction(async client=>{
    const order=await one<Order>(client,'SELECT * FROM orders WHERE id=$1 FOR UPDATE',[hint.order_id]);
    if(!order)return;
    const offer=await one<Offer & {remaining_ms:string}>(client,`SELECT *,extract(epoch FROM (expires_at-clock_timestamp()))*1000 AS remaining_ms
      FROM rider_offers WHERE id=$1`,[id]);
    if(!offer||offer.status!=='PENDING')return;
    if(Number(offer.remaining_ms)>0){await enqueue(client,'expire',id,Math.ceil(Number(offer.remaining_ms)));return}
    await client.query('UPDATE riders SET reserved_load=reserved_load-1 WHERE id=$1',[offer.rider_id]);
    await client.query("UPDATE rider_offers SET status='EXPIRED',resolved_at=now() WHERE id=$1",[id]);
    if(order.status==='READY'&&!order.rider_id)await enqueue(client,'dispatch',order.id);
  });
}
export async function acceptOffer(riderId:string,offerId:string) {
  const hint=await one<Offer>(db,'SELECT * FROM rider_offers WHERE id=$1',[offerId]);
  if(!hint||hint.rider_id!==riderId)throw new ApiError(404,'OFFER_NOT_FOUND','Offer not found');
  const order=await transaction(async client=>{
    const order=await one<Order>(client,'SELECT * FROM orders WHERE id=$1 FOR UPDATE',[hint.order_id]);
    if(!order)throw new ApiError(404,'ORDER_NOT_FOUND','Order not found');
    const offer=await one<Offer & {expired:boolean}>(client,'SELECT *,expires_at<=clock_timestamp() AS expired FROM rider_offers WHERE id=$1',[offerId]);
    if(offer?.status==='ACCEPTED'&&order.rider_id===riderId)return order;
    if(!offer||offer.status!=='PENDING'||offer.expired)throw new ApiError(409,'OFFER_EXPIRED','Offer is no longer available');
    if(order.status!=='READY'||order.rider_id)throw new ApiError(409,'ORDER_UNAVAILABLE','Order is not available for assignment');
    if(!await getLocation(riderId))throw new ApiError(409,'RIDER_OFFLINE','Rider must be online to accept');
    const rider=await client.query('UPDATE riders SET reserved_load=reserved_load-1,active_load=active_load+1 WHERE id=$1 AND reserved_load>0 RETURNING id',[riderId]);
    if(!rider.rowCount)throw new ApiError(409,'CAPACITY_UNAVAILABLE','No valid reservation');
    // Recheck against the database clock after the rider row lock is acquired.
    const accepted=await client.query("UPDATE rider_offers SET status='ACCEPTED',resolved_at=clock_timestamp() WHERE id=$1 AND status='PENDING' AND expires_at>clock_timestamp() RETURNING id",[offerId]);
    if(!accepted.rowCount)throw new ApiError(409,'OFFER_EXPIRED','Offer has expired');
    return (await one<Order>(client,'UPDATE orders SET rider_id=$2,assigned_at=now(),updated_at=now() WHERE id=$1 RETURNING *',[order.id,riderId]))!;
  });
  void notifyOrder(order.id);
  return publicOrder(order);
}
