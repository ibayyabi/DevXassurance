// PostgreSQL client layer for the pure-PostgreSQL foundation (T02).
//
// A single pg.Pool is kept on globalThis so Next.js dev HMR does not open a
// new pool on every module reload. All SQL runs against the baseline schema
// in db/migrations/0001_pure_postgres_init.sql; authorization is enforced in
// application code (see src/lib/db/authz.ts) and inside SECURITY DEFINER RPCs
// via public.current_app_user_id(), which reads the per-transaction
// app.current_user_id GUC set by withTransaction()/callRpc().
import pg from 'pg';

type QueryResultRow = pg.QueryResultRow;
type PoolClient = pg.PoolClient;

/** GUC (custom setting) that carries the acting user id inside a transaction. */
export const CURRENT_USER_GUC = 'app.current_user_id';

// Reuse the pool across dev-server module reloads (Next.js HMR).
const globalRef = globalThis as unknown as { __xassPgPool?: pg.Pool };

export function getPool(): pg.Pool {
  if (!globalRef.__xassPgPool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error('DATABASE_URL is not set (e.g. postgresql://xass:xass_secret@postgres:5432/xassurance)');
    }
    const pool = new pg.Pool({ connectionString, max: 10 });
    pool.on('error', (error) => {
      console.error('[db] idle client error:', error.message);
    });
    globalRef.__xassPgPool = pool;
  }
  return globalRef.__xassPgPool;
}

/** Run one SQL statement, returning every row. */
export async function query<T extends QueryResultRow = QueryResultRow>(
  sql: string,
  params?: unknown[],
): Promise<T[]> {
  const result = await getPool().query(sql, params);
  return result.rows as T[];
}

/** Run one SQL statement, returning the first row or null. */
export async function queryOne<T extends QueryResultRow = QueryResultRow>(
  sql: string,
  params?: unknown[],
): Promise<T | null> {
  const rows = await query<T>(sql, params);
  return rows.length > 0 ? rows[0] : null;
}

export interface TransactionOptions {
  /** Acting user id; set as app.current_user_id for RPC guards. Default: none. */
  actorId?: string | null;
}

/**
 * Run `fn` inside a single transaction. Rolls back on throw.
 * When actorId is given, `SET app.current_user_id` is applied locally so
 * SECURITY DEFINER RPCs can identify the caller.
 */
export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>,
  options: TransactionOptions = {},
): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('begin');
    if (options.actorId) {
      await client.query('select set_config($1, $2, true)', [CURRENT_USER_GUC, options.actorId]);
    }
    const value = await fn(client);
    await client.query('commit');
    return value;
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

const RPC_NAME_PATTERN = /^[a-z_][a-z0-9_]*$/i;

/** Build `select * from public.fn($1[, ...])`; object/array args are cast to jsonb. */
function buildRpcCall(fnName: string, args: unknown[]): string {
  if (!RPC_NAME_PATTERN.test(fnName)) {
    throw new Error(`Invalid RPC function name: ${fnName}`);
  }
  const placeholders = args.map((arg, index) => {
    // JSON payloads (objects/arrays) are explicitly cast to ::jsonb; Dates and
    // other node-pg-serialized natives keep their default wire format.
    const isJsonbPayload = arg !== null && arg !== undefined
      && typeof arg === 'object'
      && !(arg instanceof Date)
      && !Buffer.isBuffer(arg);
    return `$${index + 1}${isJsonbPayload ? '::jsonb' : ''}`;
  });
  return `select * from public.${fnName}(${placeholders.join(', ')})`;
}

/**
 * Wire values for a callRpc invocation. node-pg renders a JS array parameter
 * as a PostgreSQL array literal (`{"elem",...}`), which is invalid ::jsonb
 * input, so JSON payloads are serialized to their JSON text once and cast by
 * the placeholder above.
 */
function rpcWireArgs(args: unknown[]): unknown[] {
  return args.map((arg) => {
    const isJsonbPayload = arg !== null && arg !== undefined
      && typeof arg === 'object'
      && !(arg instanceof Date)
      && !Buffer.isBuffer(arg);
    return isJsonbPayload ? JSON.stringify(arg) : arg;
  });
}

export interface CallRpcOptions extends TransactionOptions {}

/**
 * Call a SECURITY DEFINER RPC (public.<fn>) that returns multiple rows (e.g.
 * RETURNS SETOF / RETURNS TABLE consumed row-wise). Same transaction and
 * actorId semantics as callRpc; returns every result row.
 */
export async function callRpcRows<T = Record<string, unknown>>(
  fnName: string,
  args: unknown[] = [],
  options: CallRpcOptions = {},
): Promise<T[]> {
  return withTransaction(async (client) => {
    const result = await client.query(buildRpcCall(fnName, args), rpcWireArgs(args) as unknown[]);
    return result.rows as T[];
  }, options);
}

/**
 * Call a SECURITY DEFINER RPC (public.<fn>) in one transaction, optionally
 * acting as actorId. For scalar functions (single result column) the value of
 * that column is returned; for table-returning functions the full result row
 * (e.g. `{ document_id, attempt_id, created, previous_storage_path }`) is
 * returned so TABLE(...) results keep all their columns.
 */
export async function callRpc<T = unknown>(
  fnName: string,
  args: unknown[] = [],
  options: CallRpcOptions = {},
): Promise<T> {
  return withTransaction(async (client) => {
    const result = await client.query(buildRpcCall(fnName, args), rpcWireArgs(args) as unknown[]);
    if (result.rows.length === 0) {
      return undefined as T;
    }
    const row = result.rows[0] as Record<string, unknown>;
    const columns = Object.keys(row);
    if (columns.length === 1) {
      return row[columns[0]] as T;
    }
    return row as T;
  }, options);
}

/** Test/dev helper: close the pooled connections (not for app code). */
export async function closePool(): Promise<void> {
  const pool = globalRef.__xassPgPool;
  if (pool) {
    globalRef.__xassPgPool = undefined;
    await pool.end();
  }
}
