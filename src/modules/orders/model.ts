import { z } from 'zod';
import type { Principal } from '../auth/auth.ts';
import { ApiError } from '../../middleware/errors.ts';

export const statuses = z.enum(['PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED']);
export type Status = z.infer<typeof statuses>;
export type Order = {
  id:string; customer_id:string; restaurant_id:string; rider_id:string|null;
  status:Status; payment_status:'PENDING'|'PAID'; total:string; items:unknown;
  pickup_lat:number; pickup_lng:number; delivery_lat:number; delivery_lng:number;
  idempotency_key:string; request_hash:string; created_at:Date; updated_at:Date;
  ready_at:Date|null; assigned_at:Date|null; picked_up_at:Date|null; delivered_at:Date|null;
};
export function canRead(order:Order, actor:Principal) {
  if (actor.role==='admin' || actor.id===order.customer_id || actor.id===order.restaurant_id || actor.id===order.rider_id) return;
  throw new ApiError(403,'FORBIDDEN','Order access denied');
}
export function publicOrder(order:Order) {
  const {request_hash: _hash,idempotency_key: _key,...data}=order;
  return {...data,total:Number(order.total)};
}
export function checkTransition(order:Order, target:Status, actor:Principal) {
  canRead(order,actor);
  if (target==='CANCELLED') {
    if (!['PLACED','ACCEPTED','READY'].includes(order.status))
      throw new ApiError(409,'ILLEGAL_TRANSITION','Order can no longer be cancelled');
    if (actor.role==='admin' || actor.id===order.restaurant_id || (actor.id===order.customer_id && order.status==='PLACED')) return;
    throw new ApiError(403,'FORBIDDEN','Cancellation is not allowed for this actor');
  }
  const next: Partial<Record<Status,Status>>={PLACED:'ACCEPTED',ACCEPTED:'READY',READY:'PICKED_UP',PICKED_UP:'DELIVERED'};
  if(next[order.status]!==target) throw new ApiError(409,'ILLEGAL_TRANSITION','Invalid order transition');
  if (['ACCEPTED','READY'].includes(target)) {
    if (actor.role!=='admin' && actor.id!==order.restaurant_id) throw new ApiError(403,'FORBIDDEN','Restaurant must update preparation status');
    if (target==='ACCEPTED' && order.payment_status!=='PAID') throw new ApiError(409,'PAYMENT_REQUIRED','Payment must succeed first');
  } else {
    if (!order.rider_id) throw new ApiError(409,'NO_RIDER','Order has no assigned rider');
    if(actor.role!=='admin' && actor.id!==order.rider_id) throw new ApiError(403,'FORBIDDEN','Assigned rider must update delivery status');
  }
}
