import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { ensureSchema } from "./ensure-schema";

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  // Loud, actionable message (visible in build logs / server logs).
  throw new Error(
    "DATABASE_URL is not set. Add it to your environment (Vercel → " +
      "Settings → Environment Variables, or .env locally), e.g. " +
      "postgresql://user:pass@host:5432/db?sslmode=require — then redeploy.",
  );
}

const globalForDb = globalThis as typeof globalThis & {
  __arenaNextJsPostgresqlPool?: Pool;
};

export const pool =
  globalForDb.__arenaNextJsPostgresqlPool ??
  new Pool({
    connectionString: databaseUrl,
  });

if (process.env.NODE_ENV !== "production") {
  globalForDb.__arenaNextJsPostgresqlPool = pool;
}

/**
 * Self-healing schema: create/repair every table and column this version of
 * the app needs, so a fresh database — or one created by an older version —
 * works without running `drizzle-kit push` by hand.
 *
 * Runs once per process, before any query (top-level await below), and never
 * crashes the app on failure: the error is logged and /api/health reports it.
 */
export const dbReady: Promise<void> = ensureSchema(pool)
  .then(() => undefined)
  .catch((err) => {
    console.error(
      "[db] schema init failed — check DATABASE_URL and connectivity:",
      (err as Error)?.message ?? err,
    );
  });

await dbReady;

export const db = drizzle(pool);
