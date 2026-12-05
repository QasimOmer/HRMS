import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Client, Pool } from 'pg';
import { config } from '../config';
import { als } from '../common/context';
import * as schema from './schema';

/**
 * A pg client that sends promise-style queries one at a time. Requests run inside one transaction (one
 * connection), and code often issues several of its queries at once (Promise.all). pg still queues those
 * itself but warns that pg@9 removes that queue; waiting here keeps the same order and behaviour without it.
 * Callback-style queries and submittables (cursors, streams) go straight through.
 */
export class SerialClient extends Client {
  tail: Promise<unknown> = Promise.resolve();
}
const passThrough = Client.prototype.query as (...args: unknown[]) => unknown;
SerialClient.prototype.query = function (this: SerialClient, ...args: unknown[]) {
  const first = args[0] as { submit?: unknown } | undefined;
  if (typeof args[args.length - 1] === 'function' || typeof first?.submit === 'function') return passThrough.apply(this, args);
  const run = this.tail.then(() => passThrough.apply(this, args));
  this.tail = run.catch(() => undefined); // a failed query must not block the ones after it
  return run;
} as typeof Client.prototype.query;

export type Database = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

@Injectable()
export class DbService implements OnModuleDestroy {
  private readonly logger = new Logger('Database');
  readonly pool: Pool;
  /** Raw handle – only for platform tables (tenants, jobs). Tenant data must go through `tx`. */
  readonly root: Database;

  constructor() {
    this.pool = new Pool({
      Client: SerialClient,
      connectionString: config().DATABASE_URL,
      max: config().DB_POOL_MAX,
      idleTimeoutMillis: 30_000,
      // Never wait forever: a stalled connect (Neon waking up, pool full) or a silently dropped connection
      // used to leave requests hanging until the process was restarted, and the host then answered 429.
      connectionTimeoutMillis: 10_000,
      query_timeout: 35_000, // client side, so it fires even when the server is gone
      statement_timeout: 30_000,
      keepAlive: true,
    });
    // Hosted Postgres (Neon, Supabase, …) closes idle connections. Without a listener, that 'error'
    // event is unhandled and crashes the whole process; the pool replaces the client on its own.
    this.pool.on('error', (err) => this.logger.warn(`Idle database connection dropped: ${err.message}`));
    this.root = drizzle(this.pool, { schema, casing: 'snake_case' });
  }

  /** The transaction bound to the current request (tenant context already set). */
  get tx(): Tx {
    const tx = als.getStore()?.tx;
    if (!tx) throw new Error('No tenant transaction in context – is the route authenticated?');
    return tx;
  }

  /**
   * Run `fn` inside a transaction with the Postgres RLS tenant set.
   * Nested calls reuse the outer transaction.
   */
  async inTenant<T>(tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    const store = als.getStore();
    if (store?.tx && store.tenantId === tenantId) return fn(store.tx);
    const role = await this.restrictedRole();
    return this.root.transaction(async (tx) => {
      if (role) await tx.execute(sql.raw(`set local role "${role}"`));
      await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
      if (store) {
        const prev = { tx: store.tx, tenantId: store.tenantId };
        store.tx = tx;
        store.tenantId = tenantId;
        try {
          return await fn(tx);
        } finally {
          store.tx = prev.tx;
          store.tenantId = prev.tenantId;
        }
      }
      return als.run({ tenantId, tx }, () => fn(tx));
    });
  }

  private rlsRole?: Promise<string | null>;

  /**
   * When the app's login can skip row-level security (superuser or BYPASSRLS, typical for one-login hosted
   * databases), company requests switch to the restricted "hrms_rls" role made by the migrations, so each
   * company only ever sees its own rows. A normal app login (like the local hrms_app) needs no switch.
   */
  private restrictedRole(): Promise<string | null> {
    this.rlsRole ??= this.pool
      .query<{ rolname: string }>(
        `select r.rolname from pg_roles r join pg_roles me on me.rolname = current_user
         where r.rolname = 'hrms_rls' and (me.rolsuper or me.rolbypassrls) and pg_has_role(current_user, r.oid, 'MEMBER')`,
      )
      .then((r) => {
        const role = r.rows[0]?.rolname ?? null;
        if (role) this.logger.log(`Company requests run as the restricted role "${role}"`);
        return role;
      })
      .catch((e) => {
        this.rlsRole = undefined; // try again on the next request
        this.logger.warn(`Could not check the database role: ${(e as Error).message}`);
        return null;
      });
    return this.rlsRole;
  }

  async onModuleDestroy() {
    await this.pool.end();
  }
}
