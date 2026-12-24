import pg, { type PoolClient, type QueryResultRow } from 'pg';
import { env } from '../config/env.ts';

export const db = new pg.Pool({ connectionString: env.DATABASE_URL, max: 10 });
db.on('error', err => console.error('Idle database connection failed', err));

export async function transaction<T>(work: (client: PoolClient) => Promise<T>, pool: pg.Pool = db): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function one<T extends QueryResultRow>(client: Pick<PoolClient,'query'>, sql: string, params: unknown[] = []): Promise<T | undefined> {
  const result = await client.query<T>(sql, params);
  return result.rows[0];
}
