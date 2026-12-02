-- Starting settings and the clinic's opening hours (Monday to Saturday, two timings a day, Sunday
-- closed). Both are editable later from the reception screen. Safe to run again.
insert into clinic_settings (id) values (1) on conflict (id) do nothing;

insert into schedule_slots (day_of_week, slot_idx, opens, closes)
select d, s.idx, s.opens, s.closes
from generate_series(0, 5) as d,
     (values (0, time '11:00', time '13:30'), (1, time '16:00', time '19:30')) as s (idx, opens, closes)
on conflict (day_of_week, slot_idx) do nothing;
