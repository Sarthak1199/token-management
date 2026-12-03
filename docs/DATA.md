# Data model

Postgres (Supabase). Created by `supabase/migrations/0001_init.sql`, starting data in `0002_seed.sql`. The app talks to it only from the server (`src/lib/repo/postgres.ts`); patients and staff never connect to the database directly.

## Tables and relations

```mermaid
erDiagram
  patients ||--o{ tokens : "has"
  sessions ||--o{ tokens : "queues"
  tokens   ||--o{ token_events : "audit"
  clinic_settings
  schedule_slots
```

| Table | One row is | Key columns |
|---|---|---|
| `clinic_settings` | The clinic-wide settings (always exactly one row, `id = 1`) | `system_on`, `booking_open_lead_min`, `booking_stop_lead_min` (0, 15, 30, 45, 60, 90 or 120), `minutes_consult` 10, `minutes_followup` 6, `minutes_procedure` 20, `near_ahead` 5, `almost_ahead` 2, `require_otp` |
| `schedule_slots` | One opening timing of a weekday (max two a day) | `day_of_week` 0 = Monday to 6, `slot_idx` 0 or 1, `opens`, `closes` (closes must be after opens). Unique per day and slot. |
| `patients` | A registered person | `id` (uuid), `patient_code` (`LG-12345`, unique), `full_name`, `phone_e164` (unique, `+91` and a mobile starting 6-9), `age` 0-120 (optional), `gender` (optional), `consent_at`, `marketing_consent`, `visits_count`, `first_registered_at`, `last_visit_at` |
| `sessions` | One clinic timing on one date, created when its first token is issued | `id` like `2026-12-02#0`, `visit_date`, `slot_idx`, `opens_at`, `closes_at`, `last_token` (the counter that hands out numbers). Unique per date and slot. |
| `tokens` | One patient's place in one session's queue | `id`, `session_id` -> sessions, `token_no`, `patient_id` -> patients, `visit_type` (Consult / Follow-up / Procedure), `status` (waiting / serving / held / done / left / no_show), `position` (queue order), `issued_at`, `called_at`, `completed_at`, `source` |
| `token_events` | One thing that happened to a token | `token_id` -> tokens, `actor` (patient / staff), `action` (booked, called, held, put_back_at_front, removed, skipped_no_show, visit_type, done, left_queue), `at`, `meta` |

Deleting a patient deletes their tokens; deleting a session deletes its tokens; audit rows keep their text but lose the link (`on delete set null`).

## Rules the database enforces itself

- **Token numbers are sequential per session with no duplicates.** `unique (session_id, token_no)`, and the number comes from `sessions.last_token`, incremented while the session row is locked. Two patients tapping at the same instant queue up on that lock.
- **One patient is served at a time.** Partial unique index `one_serving_per_session` (`status = 'serving'`).
- **One active token per patient per session.** Partial unique index `one_active_token_per_patient` (waiting, serving or held). The same phone gets the same token back; a patient who left can book again.
- **Bad data is refused:** phone format, age range, gender list, status and visit type lists, booking window dropdown values, one settings row, closing after opening.
- **"Done, call next" and "Hold" cannot skip anyone:** they run inside the same locked step and refuse if the screen's view of who is being served is out of date.
- **Row Level Security** is on for every table with no policies, and all rights are revoked from Supabase's public roles (`anon`, `authenticated`). Even with the public API key, nobody can read or write these tables.

## Indexes

`tokens (session_id, status, position)` for the queue, `tokens (patient_id)`, `sessions (visit_date)` for "everything today", `token_events (token_id)`.

## Time

Instants are `timestamptz`. Clinic days and hours are Asia/Kolkata and are worked out by the app, so nothing depends on the database's time zone. `schedule_slots.opens/closes` are plain clock times (IST).

## Not stored yet

Google Sheet outbox (phase 6), phone block list, OTP codes. Data retention: kept until a patient is deleted (a "Delete patient" action is not built yet).

## Starting data

One `clinic_settings` row with the defaults above, and Monday to Saturday 11:00-13:30 and 16:00-19:30 (Sunday closed). Both are editable from the reception screen.
