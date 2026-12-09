import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, PoolClient } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

export const createPool = () => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool({
      host: process.env.SQL_HOST,
      user: process.env.SQL_USER,
      password: process.env.SQL_PASSWORD,
      database: process.env.SQL_DB_NAME,
      max: 10,
      connectionTimeoutMillis: 15000,
    });

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
};

export const pool = createPool();
export const db = drizzle(pool, { schema });

export type TenantTransactionContext = {
  tenantId: number | null;
  userId: number | null;
  systemRole: string;
};

/**
 * Executes a callback inside a PostgreSQL transaction with session-local RLS context variables.
 */
export async function withTenantContext<T>(
  ctx: TenantTransactionContext,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [
      ctx.tenantId ? String(ctx.tenantId) : '',
    ]);
    await client.query(`SELECT set_config('app.current_user_id', $1, true)`, [
      ctx.userId ? String(ctx.userId) : '',
    ]);
    await client.query(`SELECT set_config('app.current_role', $1, true)`, [ctx.systemRole || 'ANON']);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
