-- "Skip this token": a patient who did not show up is marked no_show. They leave the queue and
-- appear in the consulted list as a no-show.
do $$
declare c text;
begin
  select conname into c from pg_constraint
   where conrelid = 'tokens'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%waiting%';
  if c is not null then
    execute format('alter table tokens drop constraint %I', c);
  end if;
end $$;

alter table tokens add constraint tokens_status_check
  check (status in ('waiting', 'serving', 'held', 'done', 'left', 'no_show'));
