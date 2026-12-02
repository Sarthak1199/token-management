# Setup and deployment

One Vercel project serves both screens: customer at `/`, reception at `/clinic`.

## 1. Database (Supabase)

1. Create a project at supabase.com. Choose the **Mumbai (ap-south-1)** region, and set a database password.
2. If you connected Supabase through Vercel's integration, `POSTGRES_URL` is already set on the project and the app uses it; nothing to copy. Otherwise: Project, **Connect**, **Transaction pooler**, copy the string (port **6543**) with your password in it, and set it as `DATABASE_URL`. (Vercel marks these values as Sensitive and never shows them again, so keep your own copy if you need to run `npm run migrate` by hand.)
3. The tables are created automatically on every production deploy (`scripts/build.mjs` runs the migrations first, and stops the deploy if they fail). To create them by hand instead, from this project folder:
   ```bash
   DATABASE_URL="postgresql://postgres.xxxx:PASSWORD@aws-0-ap-south-1.pooler.supabase.com:6543/postgres" npm run migrate
   ```
   It prints `apply 0001_init.sql`, `apply 0002_seed.sql`. Running it again just says `skip`.

## 2. Vercel environment variables

Project, Settings, Environment Variables (Production). Make secrets with `openssl rand -base64 32`.

| Name | Value |
|---|---|
| `DATA_MODE` | `supabase` |
| `DATABASE_URL` | only if `POSTGRES_URL` is not already set by the Supabase integration |
| `TOKEN_COOKIE_SECRET` | random, 16+ characters |
| `STAFF_SESSION_SECRET` | a different random, 16+ characters |
| `STAFF_USERNAME` | the reception login ID |
| `STAFF_PASSWORD` | 10+ characters. Changing it later logs everyone out. |
| `NEXT_PUBLIC_SITE_URL` | the customer link, for example `https://token-management-eight.vercel.app` (this is what the QR opens) |

The region is set to Mumbai in `vercel.json` so the app sits next to the database.

## 3. Deploy and check

Push to `main` (Vercel deploys it), or run `vercel --prod`. Then:

- `https://YOUR-LINK/api/health` shows `{"ok":true,"mode":"supabase","dbMs":...}`.
- `https://YOUR-LINK/` is the customer page; `https://YOUR-LINK/clinic` is reception.
- Log in at `/clinic`, open **Opening times** to confirm the hours, download the QR.

## Two links instead of one (optional)

Add a second domain to the same Vercel project, then set `CUSTOMER_HOST` and `STAFF_HOST` to the two hostnames (no `https://`). The customer host then serves only the customer page and the staff host only reception. Keep `NEXT_PUBLIC_SITE_URL` as the customer link.

## Local development

`npm run dev` uses in-memory demo data (`DATA_MODE=memory`) with a demo login shown on the login page. To run against a real database locally, set `DATA_MODE=supabase` and `DATABASE_URL` (add `DATABASE_SSL=off` for a plain local Postgres).

## Tests

`npm test` runs everything, including the real migration files on an in-memory Postgres engine, so no database account is needed.
