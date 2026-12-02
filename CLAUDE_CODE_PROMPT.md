# Build: Dr. Lipy Gupta Token Desk (production)

You are building the production version of a walk-in token and queue system for a single-doctor dermatology clinic. A working front-end prototype already exists. Your job is to turn it into a real, deployable app with a database, staff login, patient registration and a Google Sheet mirror.

Work in the phases listed in section 14. After each phase, run the tests, then give me a short summary of what changed and what is next. Do not skip ahead. Ask me before making any decision marked "ASK".

**Decisions already made by the client (do not re-ask):** one shared staff login used by both the receptionist and the doctor; age and gender are collected from every patient; consent is stored automatically at registration; marketing consent is a separate, optional checkbox; removing a token asks for confirmation. See section 16.

**Clinic hours are not final.** Do not invent or hard-code real opening hours. Seed the schedule from `config/timings.json`, which I will fill with the clinic's actual hours. Until then use obvious placeholder hours and label them as such in the UI. Hours are editable in the staff UI at any time.

---

## 1. Context

- **Client:** Dr. Lipy Gupta, dermatologist and cosmetologist. S-34, Green Park Family Medicine Clinic, Block S, Green Park Market, Green Park, New Delhi-110016. Phones +91-9811728073 and +91-8851081257. Email drlipygupta@gmail.com.
- **Problem:** Patients wait 2 to 3 hours, travel to the clinic, then find no tokens left. The doctor does not want appointments or reservations because of no-shows. She wants first come, first served tokens.
- **Volume:** Saturdays 70 to 80 patients, weekdays 30 to 40, about 10 minutes each. One receptionist. Patients use smartphones.
- **Delivery model:** A web app, no native app, no WhatsApp messaging (message costs rule it out). One permanent QR code opens the patient page.
- **Builder:** Sarthak (ShipIt Studio). The clinic will not touch code. All clinic settings must be editable in the staff UI.

## 2. Source of truth for design and behaviour

The prototype is at `prototype/index.html` (single file, vanilla JS) with the logo at `prototype/logo.jpg`. Read it fully before writing code. It defines:

- Both screens (patient view and clinic view), all states, all copy.
- The derived-status logic in `D()` and the wait estimate in `eta()`.
- Design tokens: fonts Bricolage Grotesque (headings, big numbers) and Instrument Sans (body). Brand teal `#17657A`, deep teal `#0E4757`, leaf green `#9BBF2F`. Light and dark mode variables exist. Match them.

Where this document and the prototype disagree, this document wins. Where the prototype is silent, ask me.

Do not copy the prototype's demo dock ("Prototype controls"), its sample patients, or its simulated clock. Those are demo only.

## 3. Stack

Use these unless you have a strong reason, in which case explain it first (ASK).

- Next.js (App Router) with TypeScript, Tailwind CSS, deployed on Vercel.
- Supabase: Postgres, Realtime, and Auth for staff. I will create the Supabase project and give you keys later, so see section 12.
- Google Sheets API through a service account.
- zod for validation, Vitest for unit tests, Playwright for end-to-end tests.
- All dates and times are Asia/Kolkata (IST). Use one small date helper module. Never use the browser clock for business logic.

## 4. Core rules (product)

### 4.1 Booking window (new, important)

Patients can book a token from anywhere, including home. Bookings are only possible inside a window around each clinic session.

- A **session** is one opening-time row for a day (for example Saturday 10:00 to 14:00 and Saturday 16:00 to 21:00 are two sessions).
- Bookings **open** `booking_open_lead_min` minutes before the session opens. Default **60**.
- Bookings **stop** `booking_stop_lead_min` minutes before the session closes. Default **60**.
- Both values are clinic-wide settings, editable in the staff UI with a dropdown (At opening, 15, 30, 45, 60, 90, 120 min).
- Example: session 11:00 to 14:00 gives a booking window of 10:00 to 13:00.
- Between sessions, or on a closed day, bookings are closed.
- The window is evaluated on the server using IST. The client only displays it.

### 4.2 Booking states

Derive the state on the server from schedule, time, queue and the on/off switch. Never store it.

| State | When | Patient sees |
|---|---|---|
| `day_closed` | No sessions today | "Closed today", next booking time |
| `before_window` | Next session's booking window has not opened | "Bookings open at X", clinic opening time, timings |
| `early_booking` | Inside window, before clinic opens | Token form. Now serving shows "Not started". Wait is counted from the opening time. |
| `open` | Inside window, clinic open, enough capacity | Normal |
| `closing` | Capacity check says 5 or fewer tokens left | No new tokens. Existing token holders see everything. |
| `full` | Capacity check says 0 left | "No more tokens today" |
| `bookings_stopped` | Past the stop time | "No more tokens are being accepted today", Now serving still shown |
| `paused` | Staff switched the token system off | "The token system is off" |

Capacity check: `tokens_left = floor((session_close - projected_finish) / 10)` where `projected_finish = max(now, session_open) + remaining_minutes_of_queue`. New tokens are blocked when `tokens_left <= reserve_tokens` (setting, default 5, which is the "closing" state).

When bookings are not accepted, patients who already hold a token still see their full token view. Everyone always sees Now serving (if a session is running), approximate wait, clinic timings and how it works. Static information (timings, how it works, contact footer, map) is always shown.

### 4.3 Tokens

- Token numbers are sequential integers per session, starting at 1. (ASK if you think per-day is better. Default is per session.)
- Issuing a token is atomic. Two patients tapping at the same instant must never get the same number. Use a counter row locked inside a transaction or a Postgres function, not a "max + 1" read.
- One active token per phone number per session. If the same phone tries again, return the existing token.
- The patient gets the token number immediately after registering. The receptionist does not confirm anything.
- No no-show penalty for now.

### 4.4 Queue statuses

`waiting`, `serving`, `held`, `done`, `left` (patient left the queue or staff removed them).

- Staff actions: **Done, call next**, **Hold this token**, **Put back at front** (from held), **Remove**, and change **visit type** per patient.
- Hold: current patient goes to `held`, next waiting patient becomes `serving`. The held patient sees "Your token is on hold, please come to the reception desk".
- Only one patient can be `serving` at a time (enforce with a partial unique index).
- Before the clinic opens (early booking) nobody is `serving`. The first "Call next" starts the session.

### 4.5 Wait estimate

Visit types and minutes (editable in settings): Consult 10, Follow-up 6, Procedure 20. Default new token is Consult. Staff can change the type.

- `remaining_minutes_of_queue = half of the serving patient's minutes + sum of minutes of all waiting patients`.
- Patient ETA = minutes of everyone ahead, plus time until the clinic opens if it has not opened.
- Show wait as "2h 55m" style, rounded to 5 minutes, with "around 7:05 pm".

### 4.5a Patient stages and alerts

Stages for a token holder: `waiting`, `near` (5 or fewer ahead), `almost` (2 or fewer), `turn`, `held`, `done`. Thresholds are settings.

Alerts fire automatically when the stage changes. There is no customer toggle UI. Sound, vibration, browser notification and screen wake lock, each best effort with graceful fallback. Because patients may book from home, the `near` alert text is "Please reach the clinic soon. Your turn is close." (matches the prototype).

## 5. Registration and patient records (new)

Patients register once. Details are saved and reused.

### 5.1 Flow

1. Patient opens the QR link. The page shows the live status (see 4.2).
2. If bookings are accepted they tap **Get my token**.
3. They enter their **mobile number** first.
4. If the number exists, show "Welcome back, <first name>" with the saved name, age and gender prefilled and editable, then continue.
5. If new, ask for **full name**, **age** and **gender** (Female, Male, Other, Prefer not to say). Age is a number from 0 to 120. These three fields plus the phone are the whole form. Keep it short and thumb friendly.
6. Below the button show a one-line notice with a link to the privacy page: "We save your name, age, gender and number to run the queue and contact you about your visit." There is no consent checkbox. Store `consent_at` automatically when the patient registers.
7. Show one separate **optional, unchecked** checkbox: "Send me clinic offers and updates." Save the answer as `marketing_consent`. The booking must work whether it is ticked or not.
8. Create or update the patient, issue the token, show the token page.

### 5.2 Rules

- Phone: Indian mobile, normalise to E.164 `+91XXXXXXXXXX`. Accept input with spaces, `+91`, `91` prefix or leading zero. Validate `^[6-9]\d{9}$` after normalising. Unique per patient.
- Patient ID format `LG-` plus a 5 digit code, generated server side, unique, not derived from the phone number.
- Keep `visits_count` and `last_visit_at` up to date. On a returning visit, update name, age and gender if the patient edited them.
- OTP verification is **not** in scope now, but design for it. Put phone verification behind an interface (`PhoneVerifier`) with a no-op implementation and a setting `require_otp` (default false). I will plug in an SMS provider later.
- Without OTP, anyone who knows a phone number could look it up. On the "welcome back" step show only the first name, never the full name, last visit or history.
- Recover your token on another device: entering the same phone number for the same session returns the active token (this is the same rule as 4.3).
- Token page persists across reloads: store an opaque signed token id in an httpOnly cookie, and fall back to localStorage.
- Patient can **Leave the queue** (status `left`). After leaving they can book again if bookings are still open.

### 5.3 Abuse protection

The QR is public and bookings can come from anywhere, so expect abuse.

- Rate limit per IP and per phone on the booking endpoint (for example 5 attempts per 10 minutes per IP). Use Upstash Redis or a Postgres based limiter, your choice, explain it.
- Honeypot field and a minimum form fill time.
- Cloudflare Turnstile support behind a setting, off by default.
- Staff can **Remove** a fake token. Optionally add a phone block list table now, UI later.

## 6. Pages and routes

Public:
- `/` patient page: header with logo and clinic name, live status board, token action or token view, clinic timings (with booking hours), how it works, footer (about, contact, map link, privacy).
- `/privacy` simple privacy page with placeholder text I will replace.

Staff (protected):
- `/clinic` clinic view.
- `/clinic/login` email and password login via Supabase Auth.
- **One shared staff account** used by the receptionist and the doctor. No roles, no per-user permissions. Everything in the clinic view is available after login. Keep sessions long (30 days) so the front desk is not logged out mid-day, and add a Log out button.

API: route handlers under `/api` for booking, token status, staff actions and settings. Validate every input with zod. Return typed errors with user-friendly messages.

### 6.1 Patient page layout (first fold)

Keep exactly the prototype order:

1. Header and status pill.
2. Board with two tiles side by side: **Now serving** and **Your token** (solid brand colour tile, bigger emphasis). If no token yet, the tile says "Get yours below".
3. Two facts: **Approx. wait** and **Clinic closes** (or **Clinic opens** during early booking, **Bookings open** before the window).
4. Token card (progress bar, headline, body text, "Your details" block with name and phone, Leave the queue).
5. Static sections: Clinic timings, How it works, footer.

Remove from the customer view: tokens left, last token issued, alert toggles.

### 6.2 Clinic view layout

Order from top:

1. **Now serving** card with name, phone, patient ID, visit type, next up, and two big buttons: Done, call next and Hold this token.
2. Summary strip: Waiting, On hold, Seen so far, Expected finish, Bookings stop, Clinic closes.
3. Two cards side by side: **Token system** (status pill, On/Off switch, reason text) and **Clinic QR** (the permanent QR, the link text, Copy link, and **Download QR (PNG and SVG)** and a printable A5 poster page).
4. **Queue**: next 5 only, plus "+ N more waiting". Columns: Token, Patient (name and phone), Patient ID, Visit type select, Waiting since, Est. consultation, action (Remove or Put back at front). **Remove asks for confirmation** ("Remove token #42 for Name? This cannot be undone." with Cancel and Remove). Include the patient's age and gender in the Now serving card.
5. **Opening times**: the two booking window dropdowns first, then one block per day with exactly two rows (second row appears after the first is filled), auto save on change, a Remove button per row, and Copy to all days. Under each row show the derived booking hours.

The QR encodes the production patient URL. It is static. It must be scannable and open the patient page (test by decoding the generated QR in a test).

## 7. Realtime

- Patient page and clinic view update live. Use Supabase Realtime on the `tokens` and `settings` tables. If the channel fails, fall back to polling `/api/status` every 5 seconds.
- Server is the clock. Return `server_now` in the status payload and display "Clinic time" from it.
- Keep payloads small. Patients receive only: now serving token number, their own entry, counts ahead, and derived state. Never send other patients' names or phones to the public page. This is important.

## 8. Data model (Postgres, Supabase migrations)

Write SQL migrations in `supabase/migrations`. Suggested shape (refine it, but keep the intent):

```sql
create table clinic_settings (
  id int primary key default 1 check (id = 1),
  system_on boolean not null default true,
  booking_open_lead_min int not null default 60,
  booking_stop_lead_min int not null default 60,
  reserve_tokens int not null default 5,
  minutes_consult int not null default 10,
  minutes_followup int not null default 6,
  minutes_procedure int not null default 20,
  near_ahead int not null default 5,
  almost_ahead int not null default 2,
  require_otp boolean not null default false,
  require_age_gender boolean not null default true,
  updated_at timestamptz not null default now()
);

create table schedule_slots (
  id uuid primary key default gen_random_uuid(),
  day_of_week smallint not null check (day_of_week between 0 and 6), -- 0 = Monday
  slot_idx smallint not null check (slot_idx in (0,1)),
  opens time not null,
  closes time not null check (closes > opens),
  unique (day_of_week, slot_idx)
);

create table patients (
  id uuid primary key default gen_random_uuid(),
  patient_code text not null unique,          -- LG-12345
  full_name text not null,
  phone_e164 text not null unique,
  age smallint check (age between 0 and 120),
  gender text check (gender in ('Female','Male','Other','Prefer not to say')),
  consent_at timestamptz not null default now(),
  marketing_consent boolean not null default false,
  visits_count int not null default 0,
  first_registered_at timestamptz not null default now(),
  last_visit_at timestamptz,
  sheet_row int
);

create table sessions (            -- one row per clinic session per date, created lazily
  id uuid primary key default gen_random_uuid(),
  visit_date date not null,
  slot_idx smallint not null,
  opens_at timestamptz not null,
  closes_at timestamptz not null,
  last_token int not null default 0,
  unique (visit_date, slot_idx)
);

create table tokens (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references sessions(id),
  token_no int not null,
  patient_id uuid not null references patients(id),
  visit_type text not null default 'Consult' check (visit_type in ('Consult','Follow-up','Procedure')),
  status text not null default 'waiting' check (status in ('waiting','serving','held','done','left')),
  position numeric not null,       -- queue order, allows "put back at front"
  issued_at timestamptz not null default now(),
  called_at timestamptz,
  completed_at timestamptz,
  source text not null default 'qr',
  sheet_row int,
  unique (session_id, token_no)
);
create unique index one_serving_per_session on tokens (session_id) where status = 'serving';
create unique index one_active_token_per_patient on tokens (session_id, patient_id) where status in ('waiting','serving','held');

create table token_events (        -- audit log of every staff and patient action
  id bigint generated always as identity primary key,
  token_id uuid references tokens(id),
  actor text not null,             -- 'patient' | staff user id | 'system'
  action text not null,
  at timestamptz not null default now(),
  meta jsonb
);

create table sheet_outbox (        -- see section 9
  id bigint generated always as identity primary key,
  kind text not null,              -- 'patient_upsert' | 'visit_upsert'
  ref_id uuid not null,
  payload jsonb not null,
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  done_at timestamptz,
  last_error text
);
```

Required database pieces:
- A Postgres function `issue_token(p_patient_id uuid, p_session_id uuid)` that locks the session row, increments `last_token`, inserts the token and returns it. It must also reject if the booking window is closed or capacity is exhausted, so rules are enforced at the database as well as the API.
- Row Level Security on every table. The public (anon) role has **no** direct table access. The patient page talks only to API routes that use the server-side service role. The single authenticated staff user has full access through policies.
- Realtime publications only for what the clinic view needs. For the patient page, broadcast a minimal sanitized channel (for example a `public_status` view or a broadcast message), not raw `tokens` rows.
- Seed script: default settings, timings read from `config/timings.json` (placeholder hours until I supply the real ones), and the one shared staff user created from env vars.

## 9. Google Sheet mirror

Supabase is the source of truth. The Sheet is a read-only mirror for the doctor.

- Use a service account. I will share one spreadsheet with it (Editor). The spreadsheet ID comes from `GOOGLE_SHEET_ID`.
- Tabs and columns (create them if missing, write a header row, freeze it):
  - `Patients`: Patient ID, Full name, Phone, Age, Gender, First registered, Last visit, Total visits, Consent given at, Marketing consent.
  - `Visits`: Date, Session, Token no, Patient ID, Full name, Phone, Age, Gender, Visit type, Booked at, Called at, Completed at, Status, Source.
- Use an **outbox** pattern. Every patient create or update and every token change writes a row to `sheet_outbox` in the same transaction. A worker drains it: a Vercel Cron route every minute (and an internal "drain now" call after booking). Retry with exponential backoff, record `last_error`, never block the booking if Google is down.
- On first write of a patient or visit, append the row and store the returned row number in `sheet_row`. On later changes update that row. Make the worker idempotent.
- Respect Sheets API quotas: batch updates, at most one request per second per sheet.
- Add a "Sync status" line in the clinic view: last successful sync time and number of pending rows.
- If `GOOGLE_*` env vars are missing, skip sync and log a clear warning. The app must still run.

## 10. Security and privacy

- This stores health-adjacent personal data of patients in India. Follow data minimisation and the Digital Personal Data Protection Act 2023 principles: collect only name and phone, store consent time, provide a privacy page, and make deletion possible (a "Delete patient" action in the clinic view, behind a confirmation, that removes the patient and cascades, and queues a Sheet row removal).
- Never log full phone numbers. Mask them in logs.
- Service role key and Google private key only on the server. Never ship them to the browser. Add a CI check or lint rule that fails if `SUPABASE_SERVICE_ROLE_KEY` is imported in client code.
- CSRF safe: cookies are `SameSite=Lax`, state-changing routes require a valid session or booking token.
- Set sensible security headers (CSP, frame-ancestors none, referrer policy).
- No personal data in URLs or query strings.
- The shared staff password lives in Supabase Auth only. Enforce a minimum password length and rate limit login attempts, since many people will know this password. Make it easy to change.

## 11. Accessibility and UX

- Mobile first. The patient page must be fast on a mid-range Android phone on 4G: aim for Lighthouse performance above 90, total JS small.
- WCAG AA contrast, visible focus states, 44 px tap targets, `aria-live` on the token status region, form errors tied to inputs.
- Plain, short copy. No jargon. Keep the prototype's wording where it exists.
- Respect `prefers-reduced-motion` and `prefers-color-scheme`.

## 12. Configuration and deferred setup

I will configure Supabase and Google later. Make that painless.

- Provide `.env.example` with every variable and a comment:
  `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_PRIVATE_KEY`, `GOOGLE_SHEET_ID`, `CRON_SECRET`, `STAFF_EMAIL`, `STAFF_PASSWORD`, `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, `RATE_LIMIT_*`.
- Put all data access behind a repository interface (`QueueRepository`, `PatientRepository`, `SettingsRepository`). Ship two implementations: `SupabaseRepository` (production) and `MemoryRepository` (local dev and tests, with sample data). Choose with `DATA_MODE=memory|supabase`. This lets the whole UI be demoed before Supabase exists.
- Write `docs/SETUP.md` with numbered steps for me: create the Supabase project, run migrations, create the Google service account, share the Sheet, set env vars on Vercel, set the cron, create the shared staff user, print the QR.
- Provide `npm run seed`, `npm run migrate` and `npm run qr` (generates the QR PNG and SVG for `NEXT_PUBLIC_SITE_URL`).
- Domain: I do not have one yet. Use the default Vercel URL and keep the site URL in one env var, so changing it later only needs a new QR.

## 13. Testing and acceptance

### Unit tests (Vitest), required

Booking window and state derivation. Use a table-driven test with a fixed IST clock. At minimum:

- Session 11:00 to 14:00, defaults 60 and 60: 09:59 is `before_window`; 10:00 is `early_booking`; 10:59 is `early_booking`; 11:00 is `open`; 12:59 is `open`; 13:00 is `bookings_stopped`; 14:00 is closed.
- Lead values 0, 30, 90 move the edges correctly.
- Two sessions on one day: between them is `before_window` for the next one; windows do not leak across sessions.
- Sunday (no sessions) is `day_closed`.
- `paused` overrides everything.
- Capacity: with 5 or fewer tokens left the state is `closing` and booking is rejected; with 0 it is `full`.
- Wait estimate: queue of mixed visit types, serving half-counted, early booking counted from opening time.
- Phone normalisation and validation cases. Age bounds and gender values.
- Registration stores `consent_at` automatically, and `marketing_consent` follows the checkbox only.
- Patient code generator uniqueness.

### Integration tests

- 50 parallel booking requests produce 50 distinct sequential token numbers and no duplicates.
- Same phone booking twice in a session returns the same token.
- Booking outside the window is rejected by the API and by the database function.
- Only one `serving` row per session can exist.
- Public API responses never contain another patient's name or phone.
- Outbox: a booking creates the right outbox rows; the worker marks them done; failures retry; a Google outage does not fail a booking.

### End-to-end (Playwright)

- Patient: open page, register as a new patient (name, age, gender), see token, reload and still see it, leave queue.
- Returning patient: enter a known phone, see "Welcome back, first name", get a token.
- Staff: log in with the shared account, Call next, Hold, Put back at front, change visit type, Remove with the confirmation dialog (cancel keeps the token, confirm removes it), switch system off and see the patient page update live, change the booking lead to 30 and see the hours change.
- Timings: edit a day, Copy to all days, Remove a row.
- QR: decode the generated QR image and assert it equals the site URL.
- Mobile viewport 390 px and desktop 1280 px, light and dark.

### Definition of done

- All tests pass in CI (GitHub Actions).
- `DATA_MODE=memory npm run dev` works end to end with no external services.
- With Supabase and Google configured, a registration appears in both the database and the Sheet within about one minute.
- No secrets in the repo. `README.md` and `docs/SETUP.md` are complete.

## 14. Phases

1. **Scaffold.** Repo, Next.js, Tailwind, lint, formatting, CI, folder layout, design tokens ported from the prototype, `MemoryRepository`. Summarise and wait.
2. **Domain logic.** Pure TypeScript module for schedule, booking window, state derivation, capacity and wait estimate, plus the unit tests above. This module is the single source of rules and is used by both API and UI.
3. **Patient experience.** Patient page with all states, registration flow, token view, alerts, using the memory repository.
4. **Clinic experience.** Staff login (memory mode can use a fake session), clinic view, settings and timings editor, QR download and poster.
5. **Supabase.** Migrations, RLS, `issue_token` function, `SupabaseRepository`, Auth, Realtime. Integration tests against a local Supabase.
6. **Google Sheet mirror.** Outbox, worker, cron route, sync status.
7. **Hardening and release.** Rate limiting, headers, accessibility pass, Lighthouse pass, e2e suite, docs, Vercel deploy instructions.

## 15. Out of scope for now

Online appointments or reservations, payments, WhatsApp or SMS messaging, OTP (interface only), multi-doctor support, patient history or prescriptions, analytics dashboards, no-show penalties, the rotating QR (the prototype had one; production uses one static QR).

## 16. Decisions and open items

Decided by the client:
1. One shared staff login for the receptionist and the doctor.
2. Collect age and gender from every patient.
3. Consent is stored automatically at registration. Marketing consent is a separate optional checkbox.
4. Remove asks for confirmation.
5. Token numbering is per session unless I tell you otherwise.

Still open. Ask me together in one message before Phase 1 and propose a default for each:
1. The clinic's real opening hours (I will supply `config/timings.json`).
2. How long to retain patient data. Suggested default: keep until the doctor deletes a patient, with the Delete patient action available.
3. The final privacy page text.
