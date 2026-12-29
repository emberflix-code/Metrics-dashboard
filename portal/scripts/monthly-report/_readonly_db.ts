// Import FIRST in a script that uses src/lib code against prod: lib/db.ts then uses this pool.
// Sessions are read-only in Postgres, and lib/db.ts's import-time schema statements are not sent at all.
import { Pool } from 'pg'
const pool: any = new Pool({
  connectionString: process.env.DATABASE_URL, max: 4, connectionTimeoutMillis: 60_000, statement_timeout: 120_000,
  ssl: /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL || '') ? false : { rejectUnauthorized: false },
  options: '-c default_transaction_read_only=on',
} as any)
const real = pool.query.bind(pool)
pool.query = (q: any, ...rest: any[]) => /^\s*(ALTER|CREATE|DROP|INSERT|UPDATE|DELETE|TRUNCATE|GRANT|COMMENT)\b/i.test(typeof q === 'string' ? q : q?.text || '')
  ? Promise.resolve({ rows: [], rowCount: 0 }) : real(q, ...rest)
;(globalThis as any)._pgPool = pool
