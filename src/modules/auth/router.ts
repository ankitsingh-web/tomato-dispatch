import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { hashPassword,verifyPassword } from './password.ts';
import { rateLimit } from '../../middleware/rateLimit.ts';
import { z } from 'zod';
import { db, one, transaction } from '../../infrastructure/db.ts';
import { ApiError } from '../../middleware/errors.ts';
import { issueToken, type Role } from './auth.ts';
import { coordinates } from '../../shared/validation.ts';

const register = z.object({
  email: z.string().email().max(254).transform(v => v.toLowerCase()),
  password: z.string().min(12).max(128),
  role: z.enum(['customer','restaurant','rider']).default('customer'),
  location: coordinates.default({lat: 0, lng: 0}),
  capacity: z.number().int().min(1).max(10).default(2)
});
const login = register.pick({email: true, password: true});

export const authRouter = Router();
authRouter.post('/register', rateLimit('register',30,60), async (req, res) => {
  const input = register.parse(req.body);
  const id = randomUUID();
  const hash = await hashPassword(input.password);
  try {
    await transaction(async client => {
      await client.query('INSERT INTO actors(id,role,email,password_hash,lat,lng) VALUES($1,$2,$3,$4,$5,$6)',
        [id,input.role,input.email,hash,input.location.lat,input.location.lng]);
      if (input.role === 'rider') await client.query('INSERT INTO riders(id,capacity) VALUES($1,$2)', [id,input.capacity]);
    });
  } catch (err) {
    if ((err as {code?: string}).code === '23505') throw new ApiError(409, 'EMAIL_EXISTS', 'Email already registered');
    throw err;
  }
  res.status(201).json({id, role:input.role, token: issueToken({id,role:input.role})});
});
authRouter.post('/login', rateLimit('login',30,60), async (req,res) => {
  const input = login.parse(req.body);
  const actor = await one<{id: string; role: Role; password_hash: string | null}>(db,
    'SELECT id,role,password_hash FROM actors WHERE email=$1', [input.email]);
  if (!actor?.password_hash || !await verifyPassword(input.password,actor.password_hash))
    throw new ApiError(401,'INVALID_CREDENTIALS','Invalid credentials');
  res.json({id:actor.id,role:actor.role,token:issueToken(actor)});
});
