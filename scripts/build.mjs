// Build for deployment. On a Vercel production deploy the database tables are brought up to date
// first (safe to repeat: finished migrations are skipped). If that fails, the build stops, so a
// deploy never goes live against a database that is missing tables. Elsewhere it is just `next build`.
import { spawnSync } from "node:child_process";

const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { stdio: "inherit", shell: process.platform === "win32" });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

const hasDb = process.env.DATABASE_URL || process.env.POSTGRES_URL;
if (process.env.VERCEL_ENV === "production" && process.env.DATA_MODE === "supabase") {
  if (!hasDb) {
    console.error("DATA_MODE=supabase but no DATABASE_URL / POSTGRES_URL is set for this deploy.");
    process.exit(1);
  }
  console.log("Production deploy: bringing the database up to date…");
  run("node", ["scripts/migrate.mjs"]);
}
run("npx", ["next", "build"]);
