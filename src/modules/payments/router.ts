import { Router, raw } from 'express';
import { notifyOrder } from '../tracking/events.ts';
import { z } from 'zod';
import { env } from '../../config/env.ts';
import { one, transaction } from '../../infrastructure/db.ts';
import { ApiError } from '../../middleware/errors.ts';
import { uuid } from '../../shared/validation.ts';
import { verifySignature } from './webhook.ts';

const eventSchema=z.object({
  id:z.string().min(1).max(200),
  type:z.literal('payment.succeeded'),
  data:z.object({order_id:uuid,amount:z.number().finite().positive().max(9999999999)})
});
export const paymentRouter=Router();
paymentRouter.post('/webhook',raw({type:'application/json',limit:'128kb'}),async(req,res)=>{
  if(!Buffer.isBuffer(req.body))throw new ApiError(400,'INVALID_BODY','Raw JSON body required');
  verifySignature(req.body,req.get('X-Signature'),env.PAYMENT_WEBHOOK_SECRET);
  let parsed:unknown;
  try{parsed=JSON.parse(req.body.toString('utf8'))}catch{throw new ApiError(400,'INVALID_BODY','Invalid JSON')}
  const event=eventSchema.parse(parsed);
  const amount=Math.round(event.data.amount*100)/100;
  if(Math.abs(amount-event.data.amount)>0.000001)throw new ApiError(400,'INVALID_AMOUNT','Amount must have at most two decimal places');
  await transaction(async client=>{
    const order=await one<{id:string;total:string;status:string;payment_status:string}>(client,'SELECT id,total,status,payment_status FROM orders WHERE id=$1 FOR UPDATE',[event.data.order_id]);
    if(!order)throw new ApiError(404,'ORDER_NOT_FOUND','Order not found');
    if(Number(order.total)!==amount)throw new ApiError(409,'AMOUNT_MISMATCH','Payment does not match order total');
    if(order.status==='CANCELLED')throw new ApiError(409,'ORDER_CANCELLED','Cannot pay a cancelled order');
    const inserted=await client.query('INSERT INTO payment_events(id,order_id,amount) VALUES($1,$2,$3) ON CONFLICT(id) DO NOTHING RETURNING id',[event.id,order.id,amount]);
    if(!inserted.rowCount)throw new ApiError(409,'REPLAYED_EVENT','Payment event was already processed');
    if(order.payment_status==='PAID')throw new ApiError(409,'ALREADY_PAID','Order was already paid');
    await client.query("UPDATE orders SET payment_status='PAID',updated_at=now() WHERE id=$1",[order.id]);
  });
  void notifyOrder(event.data.order_id);
  res.json({received:true});
});
