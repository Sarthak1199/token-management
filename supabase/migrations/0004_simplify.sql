-- Simpler database: four tables.
--   patients        everyone who has registered
--   tokens          every token of every day, each pointing at one patient
--   clinic_settings the one row of clinic-wide settings
--   schedule_slots  the weekly opening times
--
-- Removed: the sessions table (a token now carries its own date and timing; the next number is
-- worked out when the token is issued) and the token_events action log. A token has four states:
-- waiting, serving, done, skipped. Existing data is kept.

-- ---- tokens: four states ----
alter table tokens drop constraint if exists tokens_status_check;
update tokens set status = 'waiting' where status = 'held';
update tokens set status = 'skipped' where status in ('left', 'no_show');
alter table tokens add constraint tokens_status_check check (status in ('waiting', 'serving', 'done', 'skipped'));

-- ---- tokens: carry their own date and timing instead of pointing at a sessions row ----
alter table tokens add column visit_date date;
alter table tokens add column slot smallint;
update tokens t set visit_date = s.visit_date, slot = s.slot_idx from sessions s where s.id = t.session_id;
alter table tokens alter column visit_date set not null;
alter table tokens alter column slot set not null;
alter table tokens add constraint tokens_slot_check check (slot in (0, 1));

drop index if exists one_serving_per_session;
drop index if exists one_active_token_per_patient;
drop index if exists tokens_queue_idx;
alter table tokens drop constraint if exists tokens_session_id_token_no_key;
alter table tokens drop column session_id;
-- the queue is in token-number order, so the separate "position" and the unused "source" go too
alter table tokens drop column position;
alter table tokens drop column source;

alter table tokens add constraint tokens_token_no_key unique (visit_date, slot, token_no);
-- Only one patient can be served at a time in a session.
create unique index one_serving_per_session on tokens (visit_date, slot) where status = 'serving';
-- A patient holds at most one active token per session.
create unique index one_active_token_per_patient on tokens (visit_date, slot, patient_id) where status in ('waiting', 'serving');
create index tokens_day_idx on tokens (visit_date, slot, status, token_no);

drop table token_events;
drop table sessions;

-- ---- patients: only what is shown or needed ----
alter table patients drop column visits_count;
alter table patients drop column last_visit_at;
alter table patients drop column first_registered_at; -- the same moment as consent_at

-- ---- settings: drop what nothing used ----
alter table clinic_settings drop column near_ahead;
alter table clinic_settings drop column almost_ahead;
alter table clinic_settings drop column require_otp;

-- ---- schedule: the day and timing number are the key ----
alter table schedule_slots drop constraint if exists schedule_slots_day_of_week_slot_idx_key;
alter table schedule_slots drop constraint schedule_slots_pkey;
alter table schedule_slots drop column id;
alter table schedule_slots add primary key (day_of_week, slot_idx);

-- ---- issuing a token: one call, safe for many people at once ----
-- Takes a lock for that session (so two patients tapping at the same instant are handled one after
-- the other), then gives the next number. If the patient already holds an active token, the unique
-- index above refuses and nothing changes.
create or replace function issue_token(p_date date, p_slot smallint, p_patient uuid, p_now timestamptz)
returns tokens
language plpgsql
as $$
declare
  t tokens;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_date::text || '#' || p_slot::text, 0));
  insert into tokens (visit_date, slot, token_no, patient_id, issued_at)
  select p_date, p_slot, coalesce(max(token_no), 0) + 1, p_patient, p_now
  from tokens
  where visit_date = p_date and slot = p_slot
  returning * into t;
  return t;
end;
$$;

do $$
begin
  revoke all on function issue_token(date, smallint, uuid, timestamptz) from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function issue_token(date, smallint, uuid, timestamptz) from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on function issue_token(date, smallint, uuid, timestamptz) from authenticated;
  end if;
end $$;
