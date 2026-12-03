# Security and load testing

Everything here can be run again at any time. `npm test` runs the automated part; `npm run loadtest` is the simulation.

## What was tested

| Area | How | Where |
|---|---|---|
| Every API route is protected | Routes are discovered from the file system, so a new route is covered automatically. Every `/api/staff/*` route must answer 401 to no cookie, an empty, garbage, forged, expired, wrong-secret, oversized or customer-token cookie. | `tests/security-api.test.ts` |
| Cross-site requests | Every changing staff route must answer 403 to a foreign `Origin` (six variants, including `null`). | same |
| Request bodies | Wrong content type (415), body over 20 KB (413), broken JSON (400), on public and staff routes. | same |
| Injection | 14 SQL, script and path payloads in names, phone numbers, ids, dates and query strings; afterwards the tables, hours and queue are intact and the hostile names are stored as plain text. | same |
| Someone else's token | Forged, swapped and unsigned token references give nothing and cannot leave another person's token. | same |
| Privacy | The public pages and API never contain another person's name or number. | same |
| Abuse limits | Booking flood per phone, phone-number guessing per address, bots (hidden field, instant submit), password guessing per address and per login ID. | same |
| Production settings | Test-clock override ignored; cookies `Secure`, `HttpOnly`, `SameSite=Lax`; refuses to run without real secrets. | same, `tests/security.test.ts` |
| Fuzzing | Random, malformed and hostile requests at every route (about 63,000 in the deep run). Allowed: normal answers only. Not allowed: a crash, a server error, or any leak of a stack trace, SQL, file path or secret name. | `tests/fuzz.test.ts` (`FUZZ_ITERATIONS=1500` for the deep run) |
| Same behaviour on both stores | The memory store and a real Postgres engine run the same tests. | `tests/repo.contract.test.ts`, `tests/staff.test.ts` (also checks the database upgrade from the old design keeps all data) |
| Dependencies and secrets | `npm audit`: 0 vulnerabilities. Git history searched for keys and passwords: none. No `dangerouslySetInnerHTML`, `eval` or shell calls. | run by hand |
| Live site | Security headers, HTTPS redirect, hidden files (`.env`, `.git`, source) all 404, every staff route 401, forged origin 403. | run by hand |
| Stored XSS in a real browser | Patients named `<img onerror=...>`, `<script>`, `"><svg onload=...>` and a SQL string were booked; on the reception screen they appear as plain text and nothing runs. | run by hand |

## Load test (`scripts/loadtest.mjs`)

A busy clinic session against a running server, all at once: 80 patients arriving over 20 s (check phone, book, refresh every 5 s, 10% leave); 30 visitors watching the board; a spike of 300 people booking in the same instant plus 600 page loads; two reception devices refreshing every 3 s and working the queue (call next, hold, put back, skip, remove, visit type) so they sometimes collide on purpose; and an attacker sending junk, forged requests and password guesses. Afterwards it checks the database: unique and gap-free token numbers, one patient served at a time, one active token per patient, every token audited, every patient's screen equal to the database.

```bash
BASE=http://localhost:3300 STAFF_USER=... STAFF_PASS=... SERVER_PID=<pid> \
PSQL="docker exec -i <container> psql -U postgres -d <db> -At" npm run loadtest
```

### Results (production build, real Postgres 16, one machine)

| Scenario | Bookings | 5xx errors | Integrity checks | Booking in the 300-spike (median) | Normal page refresh (median) |
|---|---|---|---|---|---|
| Before tuning, database next door | 380 / 380 | 0 | all pass | 2.2 s (3 connections) | 15 ms |
| Pool of 8, database next door | 380 / 380 | 0 | all pass | 0.8 s | 15 ms |
| Before tuning, database 5 ms away | 380 / 380 | 0 | all pass | 13.9 s | 36 ms (p95 8 s) |
| After tuning, database 5 ms away (3 runs) | 380 / 380 each | 0 | all pass | 0.7 to 2.5 s | 16 to 23 ms |
| 4-minute soak, database 5 ms away | 230 / 230 | 0 | all pass | 0.7 s (spike of 150) | 16 ms (9,622 requests) |

Memory stayed flat after load (about 100 MB idle, 280 to 330 MB peak, back to about 150 MB), and the app never used more than its 8 connections.

## What testing found and fixed

1. **Malformed cookie crashed requests.** `Cookie: lg_token=%` made the app throw (a 500) on any route that reads cookies, including the main customer status call. Fixed with one safe cookie reader. *(The live site still has this until the new version is deployed.)*
2. **A name with a hidden null character crashed booking on the real database.** Names now refuse control characters with a normal message.
3. **No limit on request body size, and any content type accepted.** Bodies are now capped at 20 KB and must be JSON.
4. **Password-guessing limit could lock the receptionist out.** It counted every attempt per login ID, so a stranger's wrong guesses blocked the real login. It now counts only failures, per address, with a higher ceiling per login ID.
5. **Phone check revealed first names.** It now says only whether a number is registered.
6. **Round trips to the database dominated under load.** A booking took about 14 and a page refresh 2 to 3. Now: a booking 5, a page refresh 1 (settings and patient details are remembered for a few seconds; bookings always read the settings fresh), a token is issued in one atomic statement. Tests fail if a change adds queries.
7. **Race when the first patients of a session book at the same instant** (one got a 500). Retried automatically; verified over repeated runs.
8. **Database pool of 3 was too small** for a rush. Default is now 8 (`DATABASE_POOL_MAX`).

## Known risks and limits

- **No phone verification (OTP).** Anyone can start a token with someone else's number, which then shows that person "already in the queue". Reception can remove it. Adding OTP is the real fix.
- **The phone check and "already in the queue" message reveal whether a number is registered or queued.** Limited per address, not eliminated, until OTP.
- **Rate limits live in each server's memory.** On Vercel several servers may run, so limits are looser than they look. A shared store is a planned step.
- **One shared staff login, no second factor.** Sessions last 30 days and end when the password is changed.
- **The content security policy allows inline scripts** because Next.js needs them. Nonces would tighten it.
- **Database SSL certificates are not verified** (Supabase's pooler certificate is not in Node's store). Traffic is encrypted; supplying Supabase's CA certificate would also verify the server.
- **The load numbers come from one Mac running the server, the test and the database.** Real Vercel and Supabase will differ (more servers, real network). Do a rehearsal on the live site before opening day, with test patients removed afterwards.
- **Hosting plans.** Vercel's Hobby plan is for non-commercial use and Supabase's free plan pauses idle projects and has no automatic backups. A clinic should use paid plans for both.
