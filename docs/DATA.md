# The database, in plain words

Four tables. That is all.

```mermaid
erDiagram
  patients ||--o{ tokens : "has many"
  clinic_settings
  schedule_slots
```

## 1. `patients`: everyone who has registered
One row per person, found by their mobile number.

| Column | Meaning |
|---|---|
| `id` | internal id (what `tokens` points at) |
| `patient_code` | the friendly code, like `LG-12345` |
| `full_name`, `phone_e164` | name, and mobile number as `+91...` (unique) |
| `age`, `gender` | optional |
| `consent_at` | when they registered (the moment they agreed to the privacy notice) |
| `marketing_consent` | ticked the box for offers and updates |

## 2. `tokens`: every token of every day
One row per token. This is the queue and also the history.

| Column | Meaning |
|---|---|
| `visit_date`, `slot` | the day, and which timing of that day (0 = first, 1 = second). Together they are one "session". |
| `token_no` | the number the patient sees. Starts at 1 in each session. |
| `patient_id` | **the link to `patients`**: which patient this token belongs to |
| `visit_type` | Consult, Follow-up or Procedure (sets the wait estimate) |
| `status` | `waiting`, `serving`, `done` or `skipped` (see below) |
| `issued_at`, `called_at`, `completed_at` | when booked, when called in, when finished |

A token has four states, and no others:

- **waiting**: in the queue
- **serving**: being seen now
- **done**: consulted
- **skipped**: did not show up (or left the queue). Reception's Skip button sets it, and so does a patient tapping "Leave the queue".

The queue order is simply the token number.

## 3. `clinic_settings`: one row
`system_on` (the On/Off switch), `booking_open_lead_min` and `booking_stop_lead_min` (bookings open and stop this long before opening and closing), and the average time per visit type: `minutes_consult` 10, `minutes_followup` 6, `minutes_procedure` 20.

## 4. `schedule_slots`: the weekly opening times
One row per timing, at most two a day. `day_of_week` (0 = Monday), `slot_idx` (0 or 1), `opens`, `closes`.

## How the database protects the data
- Token numbers are consecutive with no duplicates in a session: the `issue_token` function locks the session while it hands out a number, so people tapping at the same instant are handled one after the other.
- Only one patient can be `serving` at a time, and a patient can hold only one `waiting` or `serving` token per session (unique indexes).
- Phone format, age range, gender list, the four states, the booking-window choices and "closing after opening" are all checked by the database.
- Deleting a patient deletes their tokens.
- Every table has row level security on with no policies, and the public Supabase roles have no rights. Only this app's server touches the data.

## What was removed (and why)
- **`sessions` table.** It only held a counter and the day's times. A token now carries its own date and timing, and the next number is worked out when the token is issued.
- **`token_events` table.** A log of who pressed what. Nothing used it.
- Unused columns: `position` (queue order is the token number), `source`, `visits_count`, `last_visit_at`, `first_registered_at`, `near_ahead`, `almost_ahead`, `require_otp`.
- The `held` and `left` states, and the hold, put back and remove actions.

Migration `0004_simplify.sql` upgrades an existing database and keeps its data: held tokens go back to waiting, left and no-show tokens become skipped.

## Letting the clinic read the data without being able to change it

The app's own reception screen cannot edit or delete a patient: there is no such button or API. For looking at all registrations and tokens, there are three ways, from simplest:

1. **A read-only Patients page in the reception screen** (a searchable list with a "Download as Excel" button). It uses the existing staff login, needs no extra account, and cannot change anything by design. *Not built yet.*
2. **A view-only Google Sheet** that the app copies patients and visits into. The doctor opens it like any sheet and is shared as **Viewer**, so she cannot edit it. *Planned, not built yet.*
3. **A read-only database login** for someone who uses Excel, Metabase or Looker Studio. Run once in the Supabase SQL editor (choose your own password):
   ```sql
   create role clinic_readonly login password 'choose-a-long-password';
   grant usage on schema public to clinic_readonly;
   grant select on patients, tokens to clinic_readonly;
   create policy clinic_reads_patients on patients for select to clinic_readonly using (true);
   create policy clinic_reads_tokens   on tokens   for select to clinic_readonly using (true);
   ```
   That login can read patients and tokens and nothing else: no insert, update or delete. Connect with the Supabase **Transaction pooler** string, using the user `clinic_readonly.<your-project-ref>`.

Avoid giving the clinic a Supabase dashboard login: it can edit tables unless you are on a paid plan with a read-only role.
