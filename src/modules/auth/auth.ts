import jwt from 'jsonwebtoken';
import type { RequestHandler, Request } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.ts';
import { ApiError } from '../../middleware/errors.ts';

export const roleSchema = z.enum(['customer', 'restaurant', 'rider', 'admin']);
export type Role = z.infer<typeof roleSchema>;
export type Principal = { id: string; role: Role };
const claims = z.object({ sub: z.string().uuid(), role: roleSchema });

export function issueToken(actor: Principal): string {
  return jwt.sign({ role: actor.role }, env.JWT_SECRET, {
    subject: actor.id, algorithm: 'HS256', expiresIn: '24h', issuer: 'tomato-dispatch'
  });
}

export const authenticate: RequestHandler = (req, res, next) => {
  const match = req.get('Authorization')?.match(/^Bearer (\S+)$/i);
  if (!match) return next(new ApiError(401, 'UNAUTHORIZED', 'Bearer token required'));
  try {
    const payload = claims.parse(jwt.verify(match[1], env.JWT_SECRET, { algorithms: ['HS256'], issuer: 'tomato-dispatch' }));
    res.locals.actor = { id: payload.sub, role: payload.role };
    next();
  } catch {
    next(new ApiError(401, 'UNAUTHORIZED', 'Invalid or expired token'));
  }
};

export const authorize = (...roles: Role[]): RequestHandler => (_req, res, next) => {
  const actor = res.locals.actor as Principal;
  if (!roles.includes(actor.role)) return next(new ApiError(403, 'FORBIDDEN', 'Insufficient permissions'));
  next();
};

export function principal(req: Request): Principal {
  return req.res!.locals.actor as Principal;
}

export function requireSelf(req: Request, id: string) {
  const actor = principal(req);
  if (actor.role !== 'admin' && actor.id !== id) throw new ApiError(403, 'FORBIDDEN', 'Access denied');
}
