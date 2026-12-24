import { Redis } from 'ioredis';
import { env } from '../config/env.ts';

let client: Redis | undefined;
export function redis() {
  if (!client) {
    client = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, lazyConnect: true });
    client.on('error',err=>console.error('Redis connection error:',err.message));
  }
  return client;
}
export async function closeRedis() {
  if(client){await client.quit();client=undefined}
}
