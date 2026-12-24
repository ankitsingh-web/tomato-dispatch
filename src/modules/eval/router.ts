import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { env } from '../../config/env.ts';
import { transaction } from '../../infrastructure/db.ts';
import { ApiError } from '../../middleware/errors.ts';
import { issueToken, type Role } from '../auth/auth.ts';
import { coordinates } from '../../shared/validation.ts';

const input = z.object({
  riders: z.number().int().min(0).max(1000),
  restaurants: z.number().int().min(0).max(1000),
  customers: z.number().int().min(0).max(1000),
  near: coordinates,
  rider_capacity: z.number().int().min(1).max(10).default(2)
});

export const evalRouter = Router();
evalRouter.post('/actors', async (req,res) => {
  if (!env.ENABLE_EVAL_ACTORS) throw new ApiError(404,'NOT_FOUND','Endpoint not found');
  const data = input.parse(req.body);
  const actors = await transaction(async client => {
    const create = async (role: Role, count: number) => {
      const ids = Array.from({length:count},()=>randomUUID());
      if (ids.length) {
        await client.query('INSERT INTO actors(id,role,lat,lng) SELECT id,$2,$3,$4 FROM unnest($1::uuid[]) AS id',
          [ids,role,data.near.lat,data.near.lng]);
        if (role==='rider') await client.query('INSERT INTO riders(id,capacity) SELECT id,$2 FROM unnest($1::uuid[]) AS id',[ids,data.rider_capacity]);
      }
      return ids.map(id => ({id,token:issueToken({id,role}),...(role==='rider'?{capacity:data.rider_capacity}:{})}));
    };
    return {riders:await create('rider',data.riders),restaurants:await create('restaurant',data.restaurants),customers:await create('customer',data.customers)};
  });
  res.json(actors);
});
