# API between the customer page and reception

One Next.js project, two screens, one shared Postgres database (Supabase). Tables are described in `docs/DATA.md`.

| | Customer | Reception |
|---|---|---|
| Page | `/` | `/clinic` (login at `/clinic/login`) |
| API | `/api/status`, `/api/lookup`, `/api/book`, `/api/leave` | `/api/staff/*` |
| Login | none | one shared staff login, 30 day cookie `lg_staff` |
| Sees | own token, "now serving" number, counts | names, phones, patient IDs, age, gender |

Reception changes the data; the customer page picks it up on its next refresh (every 5 s). Reception refreshes every 3 s. Both use the same database, so they cannot disagree. A customer refresh costs 2 database reads (3 if they hold a token) and a reception refresh 3, however long the queue; tests enforce this.

## Two links on one Vercel project

Add two domains to the same project and set `CUSTOMER_HOST` and `STAFF_HOST` (hostnames only). Then:

- the customer host serves `/` and the public API, and returns 404 for `/clinic` and `/api/staff/*`
- the staff host serves reception at its root (`/` opens the login or the queue) and returns 404 for the customer page

With neither set, everything works on one link (`/` and `/clinic`). Set `NEXT_PUBLIC_SITE_URL` to the **customer** link: it is what the QR code opens.

## Public API (no login)

All responses are `Cache-Control: no-store`. Times are epoch milliseconds, business rules are in IST.

- `GET /api/status` returns the board (including `nextOpensAt`, when the clinic next opens, and `nextBookingAt`, when tokens next open): `state`, `canBook`, `active`, `nowServing` (a token number, never a name), `opensAt`, `closesAt`, wait estimate, weekly `timings`, and `my` (the caller's own token, only if their token cookie or `x-token-ref` header is valid). Never contains another patient's data.
- `POST /api/lookup` `{phone}` returns `{returning, firstName}`. First name only.
- `POST /api/book` `{phone, fullName?, age?, gender?, marketingConsent?}` returns `{ref, existing, status}` and sets the token cookie. Returning patients can send just `phone`. Only the name is required for a new patient. 409 with `code` = `before_window | day_closed | bookings_stopped | paused` when bookings are closed. 409 `already_in_queue` ("You're already in the queue or getting consulted right now.") when that phone already has a token that is waiting, being seen or on hold; the first token stays as it is.
- `POST /api/leave` leaves the queue (token from cookie or `x-token-ref`).
- `GET /api/health` says whether the app reaches its database: `{ok, mode, dbMs}`. Nothing else is revealed.

## Staff API (login required)

Every route: 401 without a valid login, 403 if the request comes from another website (Origin check), 422 with a friendly `message` for bad input. Every successful call returns `{ok: true, state}` where `state` is the fresh reception state, so the screen updates from one response.

| Route | What it does |
|---|---|
| `POST /api/staff/login` `{username, password}` | Sets the 30 day cookie. Rate limited. |
| `POST /api/staff/logout` | Clears it. |
| `GET /api/staff/state` | Everything the reception screen shows. |
| `POST /api/staff/queue/next` `{servingId?}` | Done, call next. Before opening, the first call starts the session. Send the token ID the screen saw being served (or `null`). The check runs inside the same locked database step as the change, so two presses at the same instant cannot both go through: one succeeds, the other gets 409 `stale`. |
| `POST /api/staff/queue/hold` `{servingId?}` | Hold the token being served; the next one starts. Same `servingId` guard. |
| `POST /api/staff/queue/recall` `{tokenId}` | Put a held token back at the front. |
| `POST /api/staff/queue/remove` `{tokenId}` | Remove a token (the screen asks for confirmation first). It disappears from the queue and from every list. |
| `POST /api/staff/queue/skip` `{tokenId}` | Skip a token: the patient did not show up. If they were being seen, the next patient is called. They are listed with the consulted patients as a no show, and the customer sees "Your token was skipped". |
| `POST /api/staff/queue/visit-type` `{tokenId, visitType}` | Consult, Follow-up or Procedure. Changes wait estimates. |
| `POST /api/staff/system` `{on}` | Token system On/Off. Off blocks new tokens; places in the queue are kept. |
| `PUT /api/staff/settings` | `bookingOpenLeadMin`, `bookingStopLeadMin`: 0, 15, 30, 45, 60, 90 or 120. |
| `PUT /api/staff/schedule` `{days:[{day, rows:[{opens, closes}]}]}` | Weekly opening times, day 0 = Monday, up to two rows a day. |
| `GET /api/staff/qr?format=png\|svg&download=1` | The permanent QR for `NEXT_PUBLIC_SITE_URL`. The screen shows the SVG and offers the PNG download. |
| `GET /api/staff/consulted?range=today\|7d\|30d\|custom&from=&to=` | Patients whose consultation is finished, and no-shows (default today). `7d` and `30d` include today. Custom takes `from` and `to` as `YYYY-MM-DD`, up to one year, newest first, at most 500 rows (`total` and `truncated` say if there are more). Each row has `outcome`: `consulted` or `no_show`. Returns name, phone, patient ID, age, gender, visit type, booked time, consulted from and to, and minutes with the doctor. |

## Rules both sides share

- `resolveNow()` in `src/lib/server/session.ts` is the one place that decides which session is running. The customer page and reception both call it, so they cannot disagree.
- A session stays running after its closing time while anyone is still waiting, being served or on hold, so the queue can be finished. Bookings stay stopped.
- There are no token limits. Only the booking window and the On/Off switch stop new tokens.
- Only one patient is served at a time.

## Login

One shared account for the receptionist and the doctor. Local demo (memory mode only, never in production): login ID `lipy.reception`, password `LipyDesk@2026`. In production set `STAFF_USERNAME`, `STAFF_PASSWORD` and `STAFF_SESSION_SECRET`; without them login is disabled. Phase 5 moves the password into Supabase Auth.

## Security notes

- Production refuses to start signing cookies unless `TOKEN_COOKIE_SECRET` and `STAFF_SESSION_SECRET` are set (16+ characters). The demo login and the `?devNow=` clock override only exist in local memory mode.
- `STAFF_PASSWORD` must be 10+ characters in production. A staff session is tied to the current login ID and password, so changing the password logs everyone out.
- Staff routes check the login cookie first, then (for changes) that the request came from the same site.
- Headers set on every response: `X-Frame-Options: DENY`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`; in production also a Content-Security-Policy (own files plus the Google Maps embed) and HSTS. Reception pages are `no-store`.
- Rate limits are in memory per server for now; phase 7 moves them to a shared store.
