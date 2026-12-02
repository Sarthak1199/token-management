// Applies supabase/migrations/*.sql in order, once each. Usage: DATABASE_URL=... npm run migrate
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

// Reads DATABASE_URL, or POSTGRES_URL (what Vercel's Supabase integration sets). `vercel env pull .env.local`
// puts it in .env.local, which this script loads.
const raw = process.env.DATABASE_URL || process.env.POSTGRES_URL;
if (!raw) {
  console.error("No connection string found. Set DATABASE_URL, or run `vercel env pull .env.local` first.");
  process.exit(1);
}
// Same clean-up as the app: sslmode=require would make the driver reject Supabase's pooler certificate.
const url = (() => {
  try {
    const u = new URL(raw);
    for (const k of ["sslmode", "supa", "sslcert", "sslkey", "sslrootcert", "pgbouncer"]) u.searchParams.delete(k);
    return u.toString();
  } catch {
    return raw;
  }
})();

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "supabase", "migrations");
const client = new pg.Client({ connectionString: url, ssl: process.env.DATABASE_SSL === "off" ? false : { rejectUnauthorized: false } });
await client.connect();
try {
  await client.query("create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())");
  const done = new Set((await client.query("select name from schema_migrations")).rows.map((r) => r.name));
  for (const file of (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort()) {
    if (done.has(file)) {
      console.log(`skip   ${file} (already applied)`);
      continue;
    }
    await client.query("begin");
    try {
      await client.query(await readFile(path.join(dir, file), "utf8"));
      await client.query("insert into schema_migrations (name) values ($1)", [file]);
      await client.query("commit");
      console.log(`apply  ${file}`);
    } catch (e) {
      await client.query("rollback");
      throw new Error(`${file} failed: ${e.message}`);
    }
  }
  console.log("Database is up to date.");
} finally {
  await client.end();
}
