import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';
import { env } from '../config/env.ts';
import { db, transaction } from './db.ts';

export async function migrate() {
  const dir = new URL('../../migrations/', import.meta.url);
  // Migrations use a direct connection for hosted PostgreSQL, not PgBouncer.
  const pool = env.NEON_DATABASE_URL_UNPOOLED
    ? new pg.Pool({ connectionString: env.NEON_DATABASE_URL_UNPOOLED, max: 1 })
    : db;
  try {
    await transaction(async client => {
      await client.query('SELECT pg_advisory_xact_lock(921043)');
      await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
      const applied = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map(row => row.name));
      for (const name of (await readdir(dir)).filter(n => n.endsWith('.sql')).sort()) {
        if (applied.has(name)) continue;
        await client.query(await readFile(new URL(name, dir), 'utf8'));
        await client.query('INSERT INTO schema_migrations(name) VALUES($1)', [name]);
        console.log('Applied migration', name);
      }
    }, pool);
  } finally {
    if (pool !== db) await pool.end();
  }
}

if (process.argv[1] && import.meta.url === new URL('file:' + process.argv[1]).href) {
  try { await migrate(); } finally { await db.end(); }
}
