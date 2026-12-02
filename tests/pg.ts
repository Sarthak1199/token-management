import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PostgresRepository, type Db } from "@/lib/repo/postgres";

const MIGRATIONS = ["0001_init.sql", "0002_seed.sql"].map((f) => readFileSync(path.join(__dirname, "..", "supabase", "migrations", f), "utf8"));

type Runner = { query: (t: string, p?: unknown[]) => Promise<{ rows: unknown[] }> };

/** A real Postgres engine in memory (PGlite) running the project's actual migration files. */
export async function createTestDatabase() {
  const pg = new PGlite();
  for (const sql of MIGRATIONS) await pg.exec(sql);
  const stats = { queries: 0 };

  const wrap = (r: Runner, inTx: boolean): Db => ({
    async query(text, params) {
      stats.queries++;
      return (await r.query(text, params)).rows as never;
    },
    tx: async (fn) => (inTx ? fn(wrap(r, true)) : pg.transaction(async (tx) => fn(wrap(tx as unknown as Runner, true)))),
  });
  const db = wrap(pg as unknown as Runner, false);

  return {
    pg,
    db,
    stats,
    repo: new PostgresRepository(db),
    /** Back to a freshly migrated database. */
    async reset() {
      await pg.exec("truncate token_events, tokens, sessions, patients, schedule_slots, clinic_settings restart identity cascade");
      await pg.exec(MIGRATIONS[1]);
      stats.queries = 0;
    },
  };
}
