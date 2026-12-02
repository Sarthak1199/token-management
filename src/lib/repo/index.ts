import { MemoryRepository } from "./memory";
import { createPgPoolDb, PostgresRepository } from "./postgres";
import type { Repository } from "./types";

const g = globalThis as unknown as { __repo?: Repository };

/**
 * The one data store for the whole app, shared by the customer page and reception.
 *   DATA_MODE=supabase  Postgres (Supabase) through DATABASE_URL. Required in production.
 *   DATA_MODE=memory    Local demo only; data lives in this server's memory.
 */
export function getRepository(): Repository {
  if (g.__repo) return g.__repo;
  const mode = process.env.DATA_MODE ?? "memory";

  if (mode === "supabase") {
    // DATABASE_URL, or POSTGRES_URL, which Vercel's Supabase integration sets by itself.
    const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!url) throw new Error("DATA_MODE=supabase needs DATABASE_URL (or POSTGRES_URL): the Supabase connection string.");
    return (g.__repo = new PostgresRepository(createPgPoolDb(url)));
  }
  if (mode !== "memory") throw new Error(`Unknown DATA_MODE "${mode}". Use "supabase" or "memory".`);

  // Serverless servers do not share memory: the customer page and reception would see different queues.
  if (process.env.NODE_ENV === "production" && process.env.ALLOW_MEMORY_IN_PRODUCTION !== "1") {
    throw new Error('In production set DATA_MODE=supabase (and DATABASE_URL). In-memory data is not shared between servers.');
  }
  return (g.__repo = new MemoryRepository({ sample: process.env.NODE_ENV !== "production" && process.env.DEMO_SAMPLE !== "0" }));
}

/** Tests only. */
export function setRepository(repo: Repository | undefined) {
  g.__repo = repo;
}
