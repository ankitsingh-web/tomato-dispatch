import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);
export async function hashPassword(password: string, salt = randomBytes(16).toString('hex')) {
  const hash = await scryptAsync(password, salt, 64) as Buffer;
  return salt + ':' + hash.toString('hex');
}
export async function verifyPassword(password: string, stored: string) {
  const computed = await hashPassword(password, stored.split(':')[0]);
  return timingSafeEqual(Buffer.from(computed), Buffer.from(stored));
}

