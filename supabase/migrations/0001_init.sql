-- Dr. Lipy Gupta token desk: tables, relations, rules.
-- Times are stored as timestamptz (absolute instants). Clinic days and hours are Asia/Kolkata;
-- the app converts, so nothing here depends on the database time zone.

-- One row of clinic-wide settings (the check keeps it to a single row).
create table clinic_settings (
  id int primary key default 1 check (id = 1),
  system_on boolean not null default true,
  booking_open_lead_min int not null default 60 check (booking_open_lead_min in (0, 15, 30, 45, 60, 90, 120)),
  booking_stop_lead_min int not null default 60 check (booking_stop_lead_min in (0, 15, 30, 45, 60, 90, 120)),
  minutes_consult int not null default 10 check (minutes_consult > 0),
  minutes_followup int not null default 6 check (minutes_followup > 0),
  minutes_procedure int not null default 20 check (minutes_procedure > 0),
  near_ahead int not null default 5,
  almost_ahead int not null default 2,
  require_otp boolean not null default false,
  updated_at timestamptz not null default now()
);

-- Weekly opening times: up to two timings a day. day_of_week 0 = Monday.
create table schedule_slots (
  id uuid primary key default gen_random_uuid(),
  day_of_week smallint not null check (day_of_week between 0 and 6),
  slot_idx smallint not null check (slot_idx in (0, 1)),
  opens time not null,
  closes time not null,
  check (closes > opens),
  unique (day_of_week, slot_idx)
);

-- Everyone who has registered. The phone number identifies a patient.
create table patients (
  id uuid primary key default gen_random_uuid(),
  patient_code text not null unique,
  full_name text not null,
  phone_e164 text not null unique check (phone_e164 ~ '^\+91[6-9][0-9]{9}$'),
  age smallint check (age between 0 and 120),
  gender text check (gender in ('Female', 'Male', 'Other', 'Prefer not to say')),
  consent_at timestamptz not null default now(),
  marketing_consent boolean not null default false,
  visits_count int not null default 0,
  first_registered_at timestamptz not null default now(),
  last_visit_at timestamptz
);

-- One clinic session on one date (for example Wednesday 11:00 to 13:30). Created when its first
-- token is issued. id looks like "2026-12-02#0" (date + timing number). last_token is the counter
-- that hands out sequential token numbers; it is locked while a token is issued.
create table sessions (
  id text primary key,
  visit_date date not null,
  slot_idx smallint not null check (slot_idx in (0, 1)),
  opens_at timestamptz not null,
  closes_at timestamptz not null,
  last_token int not null default 0,
  unique (visit_date, slot_idx)
);

-- One token = one patient's place in one session's queue.
create table tokens (
  id uuid primary key default gen_random_uuid(),
  session_id text not null references sessions (id) on delete cascade,
  token_no int not null,
  patient_id uuid not null references patients (id) on delete cascade,
  visit_type text not null default 'Consult' check (visit_type in ('Consult', 'Follow-up', 'Procedure')),
  status text not null default 'waiting' check (status in ('waiting', 'serving', 'held', 'done', 'left')),
  position double precision not null, -- queue order; "put back at front" gives a smaller number
  issued_at timestamptz not null default now(),
  called_at timestamptz,
  completed_at timestamptz,
  source text not null default 'qr',
  unique (session_id, token_no)
);

-- Only one patient can be served at a time in a session.
create unique index one_serving_per_session on tokens (session_id) where status = 'serving';
-- A patient holds at most one active token per session (the same phone gets the same token back).
create unique index one_active_token_per_patient on tokens (session_id, patient_id) where status in ('waiting', 'serving', 'held');
create index tokens_queue_idx on tokens (session_id, status, position);
create index tokens_patient_idx on tokens (patient_id);
create index sessions_date_idx on sessions (visit_date);

-- Audit trail of what patients and staff did to tokens.
create table token_events (
  id bigint generated always as identity primary key,
  token_id uuid references tokens (id) on delete set null,
  actor text not null, -- 'patient' or 'staff'
  action text not null,
  at timestamptz not null default now(),
  meta jsonb
);
create index token_events_token_idx on token_events (token_id);

-- Row Level Security: switched on for every table with no policies, so the public (anon) and
-- logged-in (authenticated) roles can read and write nothing. Only the server, using the database
-- owner connection, touches data. Patients and staff never talk to the database directly.
alter table clinic_settings enable row level security;
alter table schedule_slots enable row level security;
alter table patients enable row level security;
alter table sessions enable row level security;
alter table tokens enable row level security;
alter table token_events enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on all tables in schema public from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on all tables in schema public from authenticated;
  end if;
end $$;
