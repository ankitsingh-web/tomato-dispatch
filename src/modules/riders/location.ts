import { redis } from '../../infrastructure/redis.ts';
import { env } from '../../config/env.ts';
import type { Coordinates } from '../../shared/validation.ts';

const geoKey='tomato:riders:geo';
const heartbeatKey='tomato:riders:heartbeat';
export type RiderLocation=Coordinates & {updated_at:number};

export async function recordLocation(id:string,coords:Coordinates) {
  const now=Date.now();
  const r=redis();
  const result=await r.multi()
    .geoadd(geoKey,coords.lng,coords.lat,id)
    .zadd(heartbeatKey,now,id)
    .set('tomato:rider:location:'+id,JSON.stringify({...coords,updated_at:now}),'EX',env.RIDER_OFFLINE_SECONDS)
    .publish('tomato:tracking',JSON.stringify({rider_id:id}))
    .exec();
  if(!result||result.some(([err])=>err))throw new Error('Could not record rider location');
  return {...coords,updated_at:now};
}
export async function getLocation(id:string):Promise<RiderLocation|null> {
  const value=await redis().get('tomato:rider:location:'+id);
  return value?JSON.parse(value):null;
}
export async function nearby(coords:Coordinates):Promise<string[]> {
  const r=redis();
  const ids=await r.geosearch(geoKey,'FROMLONLAT',coords.lng,coords.lat,'BYRADIUS',env.DISPATCH_RADIUS_KM,'km','ASC') as string[];
  if(!ids.length)return [];
  const scores=await r.zmscore(heartbeatKey,...ids);
  const cutoff=Date.now()-env.RIDER_OFFLINE_SECONDS*1000;
  return ids.filter((_,i)=>scores[i]!==null&&Number(scores[i])>cutoff);
}

export async function removeOffline() {
  // Lua checks heartbeat and removes stale members as one operation, without racing new pings.
  await redis().eval(`local ids=redis.call('ZRANGEBYSCORE',KEYS[2],'-inf',ARGV[1],'LIMIT',0,500)
    if #ids>0 then redis.call('ZREM',KEYS[1],unpack(ids));redis.call('ZREM',KEYS[2],unpack(ids)) end
    return #ids`,2,geoKey,heartbeatKey,Date.now()-env.RIDER_OFFLINE_SECONDS*1000);
}
