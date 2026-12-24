import { Router } from 'express';
import { notifyOrder } from '../tracking/events.ts';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { db, one, transaction } from '../../infrastructure/db.ts';
import { authenticate, authorize, principal } from '../auth/auth.ts';
import { ApiError } from '../../middleware/errors.ts';
import { coordinates, uuid } from '../../shared/validation.ts';
import { canRead, checkTransition, publicOrder, statuses, type Order } from './model.ts';

const item=z.object({name:z.string().min(1).max(200).optional(),quantity:z.number().int().positive().max(100).default(1),price:z.number().positive().optional()}).passthrough();
const createSchema=z.object({
  restaurant_id:uuid.optional(), restaurantId:uuid.optional(),
  total:z.number().finite().positive().max(9999999999).optional(),
  items:z.array(item).max(100).default([]),
  delivery_location:coordinates.optional(), deliveryLocation:coordinates.optional(),
  dropoff:coordinates.optional(), delivery:coordinates.optional(),
  delivery_lat:z.number().optional(),delivery_lng:z.number().optional()
}).superRefine((d,ctx)=>{
  if(!d.restaurant_id&&!d.restaurantId) ctx.addIssue({code:'custom',message:'restaurant_id is required'});
  if(d.restaurant_id&&d.restaurantId&&d.restaurant_id!==d.restaurantId)ctx.addIssue({code:'custom',message:'Conflicting restaurant identifiers'});
  if((d.delivery_lat===undefined)!==(d.delivery_lng===undefined))ctx.addIssue({code:'custom',message:'Both delivery coordinates are required'});
});
function stable(value:unknown):string {
  if(Array.isArray(value)) return '['+value.map(stable).join(',')+']';
  if(value && typeof value==='object')return '{'+Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>JSON.stringify(k)+':'+stable(v)).join(',')+'}';
  return JSON.stringify(value) ?? 'null';
}
export const ordersRouter=Router();
ordersRouter.use(authenticate);
ordersRouter.post('/',authorize('customer'),async(req,res)=>{
  const key=z.string().min(1).max(200).parse(req.get('Idempotency-Key'));
  const input=createSchema.parse(req.body);
  const actor=principal(req);
  const restaurantId=input.restaurant_id??input.restaurantId;
  const total=Math.round((input.total??input.items.reduce((sum,i)=>sum+(i.price??0)*i.quantity,0))*100)/100;
  if(!Number.isFinite(total)||total<=0||total>9999999999)throw new ApiError(400,'INVALID_TOTAL','A positive total is required');
  const supplied=input.delivery_location??input.deliveryLocation??input.dropoff??input.delivery??(input.delivery_lat!==undefined?coordinates.parse({lat:input.delivery_lat,lng:input.delivery_lng}):undefined);
  const hash=createHash('sha256').update(stable({restaurantId,total,items:input.items,delivery:supplied??null})).digest('hex');
  const result=await transaction(async client=>{
    const existing=await one<Order>(client,'SELECT * FROM orders WHERE customer_id=$1 AND idempotency_key=$2',[actor.id,key]);
    if(existing){
      if(existing.request_hash!==hash)throw new ApiError(409,'IDEMPOTENCY_CONFLICT','Key was used with a different request');
      return {order:existing,created:false};
    }
    const restaurant=await one<{lat:number;lng:number}>(client,"SELECT lat,lng FROM actors WHERE id=$1 AND role='restaurant'",[restaurantId]);
    if(!restaurant)throw new ApiError(404,'RESTAURANT_NOT_FOUND','Restaurant not found');
    const customer=await one<{lat:number;lng:number}>(client,"SELECT lat,lng FROM actors WHERE id=$1 AND role='customer'",[actor.id]);
    if(!customer)throw new ApiError(404,'CUSTOMER_NOT_FOUND','Customer not found');
    const delivery=supplied??customer;
    const order=await one<Order>(client,`INSERT INTO orders
      (id,customer_id,restaurant_id,total,items,pickup_lat,pickup_lng,delivery_lat,delivery_lng,idempotency_key,request_hash)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
      ON CONFLICT(customer_id,idempotency_key) DO NOTHING RETURNING *`,[randomUUID(),actor.id,restaurantId,total,JSON.stringify(input.items),restaurant.lat,restaurant.lng,delivery.lat,delivery.lng,key,hash]);
    if(order)return {order,created:true};
    const duplicate=await one<Order>(client,'SELECT * FROM orders WHERE customer_id=$1 AND idempotency_key=$2',[actor.id,key]);
    if(!duplicate||duplicate.request_hash!==hash)throw new ApiError(409,'IDEMPOTENCY_CONFLICT','Key was used with a different request');
    return {order:duplicate,created:false};
  });
  res.status(result.created?201:200).json(publicOrder(result.order));
});
ordersRouter.get('/:id',async(req,res)=>{
  const id=uuid.parse(req.params.id);
  const order=await one<Order>(db,'SELECT * FROM orders WHERE id=$1',[id]);
  if(!order)throw new ApiError(404,'ORDER_NOT_FOUND','Order not found');
  canRead(order,principal(req));
  res.json(publicOrder(order));
});
ordersRouter.post('/:id/status',async(req,res)=>{
  const id=uuid.parse(req.params.id),target=z.object({status:statuses}).parse(req.body).status;
  const actor=principal(req);
  const updated=await transaction(async client=>{
    const current=await one<Order>(client,'SELECT * FROM orders WHERE id=$1 FOR UPDATE',[id]);
    if(!current)throw new ApiError(404,'ORDER_NOT_FOUND','Order not found');
    checkTransition(current,target,actor);
    if(target==='CANCELLED'){
      const pending=await one<{id:string;rider_id:string}>(client,"SELECT id,rider_id FROM rider_offers WHERE order_id=$1 AND status='PENDING'",[id]);
      if(pending){
        await client.query('UPDATE riders SET reserved_load=reserved_load-1 WHERE id=$1',[pending.rider_id]);
        await client.query("UPDATE rider_offers SET status='CANCELLED',resolved_at=now() WHERE id=$1",[pending.id]);
      }
    }
    if((target==='CANCELLED'||target==='DELIVERED') && current.rider_id)
      await client.query('UPDATE riders SET active_load=active_load-1 WHERE id=$1',[current.rider_id]);
    const row=await one<Order>(client,`UPDATE orders SET status=$2,updated_at=now(),
      ready_at=CASE WHEN $2='READY' THEN now() ELSE ready_at END,
      picked_up_at=CASE WHEN $2='PICKED_UP' THEN now() ELSE picked_up_at END,
      delivered_at=CASE WHEN $2='DELIVERED' THEN now() ELSE delivered_at END
      WHERE id=$1 RETURNING *`,[id,target]);
    if(target==='READY')await client.query("INSERT INTO outbox(id,kind,entity_id) VALUES($1,'dispatch',$2)",[randomUUID(),id]);
    return row!;
  });
  void notifyOrder(updated.id);
  res.json(publicOrder(updated));
});
