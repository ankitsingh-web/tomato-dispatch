import { EventEmitter } from 'node:events';
import { Redis } from 'ioredis';
import { env } from '../../config/env.ts';
import { redis } from '../../infrastructure/redis.ts';

export type TrackingEvent={order_id?:string;rider_id?:string};
export const trackingEvents=new EventEmitter();
trackingEvents.setMaxListeners(0);
export async function notifyOrder(id:string){
  try{await redis().publish('tomato:tracking',JSON.stringify({order_id:id}))}
  catch(err){console.error('Tracking event publication failed',err)}
}
export async function startTrackingEvents(){
  const subscription=new Redis(env.REDIS_URL,{lazyConnect:true,maxRetriesPerRequest:2});
  subscription.on('error',err=>console.error('Tracking subscription error',err.message));
  subscription.on('message',(_channel,data)=>{
    try{trackingEvents.emit('update',JSON.parse(data))}
    catch(err){console.error('Malformed tracking event',err)}
  });
  await subscription.subscribe('tomato:tracking');
  return async()=>{await subscription.quit()};
}
