import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { db } from '../src/infrastructure/db.ts';
import { migrate } from '../src/infrastructure/migrate.ts';
import { hashPassword } from '../src/modules/auth/password.ts';

try{
  const email=z.string().email().parse(process.env.ADMIN_EMAIL).toLowerCase();
  const password=z.string().min(12).max(128).parse(process.env.ADMIN_PASSWORD);
  await migrate();
  const id=randomUUID();
  await db.query("INSERT INTO actors(id,role,email,password_hash,lat,lng) VALUES($1,'admin',$2,$3,0,0)",[id,email,await hashPassword(password)]);
  console.log('Admin created:',id);
}finally{await db.end()}
