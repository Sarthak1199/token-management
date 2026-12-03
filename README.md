# Dr. Lipy Gupta Token Desk

Walk-in token and queue system. Spec: `CLAUDE_CODE_PROMPT.md`.

**Status:** customer view, reception view and the Supabase (Postgres) database are built. The Google Sheet mirror and hardening are next. Docs: `docs/SETUP.md` (deploy), `docs/DATA.md` (tables), `docs/API.md` (APIs).

## Run

```bash
npm install
npm run dev      # http://localhost:3000, DATA_MODE=memory, no external services
npm test         # unit and integration tests
```

## Trying the patient view

The server is the clock. In memory mode only, add `?devNow=YYYY-MM-DDTHH:MM` (IST) to pretend it is that time:

- `/?devNow=2026-12-02T12:00` tokens open, queue running
- `/?devNow=2026-12-02T09:30` early booking, clinic not started
- `/?devNow=2026-12-02T08:30` before the booking window
- `/?devNow=2026-12-06T12:00` closed day (Sunday)

Demo returning patient: `98765 43210` (shows "Welcome back, Priya").

## Reception view

Open `/clinic` and log in. Demo login (local memory mode only): login ID `lipy.reception`, password `LipyDesk@2026`. Add `?devNow=2026-12-02T11:30` to `/clinic` to work with the same pretend time as the customer page.

## Layout

- `src/lib/domain` pure rules: schedule, booking window, state, capacity, wait, stages, phone/patient validation
- `src/lib/repo` repository interface, `PostgresRepository` (production) and `MemoryRepository` (local demo)
- `supabase/migrations` the database tables; `npm run migrate` applies them
- `src/lib/server` booking service, public status builder, rate limit, signed token cookie
- `src/app/api` route handlers; `src/components` patient UI
- `config/timings.json` the clinic's opening hours for the local demo (the database holds them in production)
