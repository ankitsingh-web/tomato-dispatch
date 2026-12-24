import type { RequestHandler } from 'express';
import { redis } from '../infrastructure/redis.ts';
import { ApiError } from './errors.ts';

export function rateLimit(scope:string,limit:number,windowSeconds:number):RequestHandler {
  return async(req,res,next)=>{
    const subject=(res.locals.actor as {id?:string}|undefined)?.id??req.ip??'unknown';
    const key='tomato:ratelimit:'+scope+':'+subject;
    const count=Number(await redis().eval(
      "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end;return n",1,key,windowSeconds));
    if(count>limit){
      res.set('Retry-After',String(windowSeconds));
      next(new ApiError(429,'RATE_LIMITED','Too many requests'));
      return;
    }
    next();
  };
}
