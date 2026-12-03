-- Batch Traceability 28/11/2026: repair the SHARED DRAFT row from the paper sheets.
-- NOT RUN. Review the "-- CHECK" / "-- FROM PHOTO" lines first.
-- Run ONLY when no operator has Batch Traceability open for 28/11 (their browsers would merge old values back).
--
-- Rules used (confirmed by user): 1st storage stop = 2nd storage start; finish tank = FST 1/2.
-- 2nd storage STOP is left EMPTY (not confirmed). Row ids, finish times and other rows are kept.
-- Tanks: even batch no. = 1st Attrition Mill, odd = 2nd Attrition Mill (as on the paper); LST tank = LST1/2.
-- Batch 4476 (not on the paper) is left as it is, except its finish tank.

-- 1) backup
create table if not exists operator_shared_draft_backup_20261129 as
  select * from operator_shared_draft where section='batch_traceability' and log_date='2026-11-28';

-- 2) repair
with fix(batch_no, charge_start, hs_start, lst_start, lst_stop, s1_start, s2_start) as (values
  ('4436', '07:30', '07:50', '08:20', '08:45', '08:20', '08:30'), -- photo: charge stop / HS start 07:50
  ('4437', '07:35', '07:50', '08:30', '08:50', '08:30', '08:40'),
  ('4438', '08:45', '09:00', '09:40', '10:00', '09:40', '09:50'),
  ('4439', '08:50', '09:10', '09:45', '10:05', '09:45', '09:55'),
  ('4440', '10:00', '10:15', '11:00', '11:15', '11:00', '11:05'),
  ('4441', '10:05', '10:20', '11:00', '11:20', '11:00', '11:10'),
  ('4442', '11:15', '11:30', '12:10', '12:25', '12:10', '12:20'),
  ('4443', '11:20', '11:40', '12:10', '12:30', '12:10', '12:20'),
  ('4444', '12:25', '12:40', '13:10', '13:35', '13:10', '13:20'),
  ('4445', '12:30', '12:45', '13:20', '13:40', '13:20', '13:30'), -- FROM PHOTO
  ('4446', '13:35', '13:50', '14:30', '14:45', '14:30', '14:35'), -- FROM PHOTO, CHECK charge start 01:30/01:35 PM
  ('4447', '13:40', '14:00', '14:30', '14:50', '14:30', '14:40'), -- FROM PHOTO
  ('4448', '14:45', '15:00', '15:30', '15:55', '15:30', '15:35'), -- FROM PHOTO, hard to read: CHECK all
  ('4449', '14:50', '15:10', '15:45', '16:00', '15:45', '15:55'), -- FROM PHOTO, CHECK charge start
  ('4450', '15:55', '16:10', '16:50', '17:10', '16:50', '16:55'), -- FROM PHOTO
  ('4451', '16:00', '16:15', '16:50', '17:10', '16:50', '17:00'), -- FROM PHOTO
  ('4452', '17:05', '17:20', '18:00', '18:15', '18:00', '18:05'), -- FROM PHOTO
  ('4453', '17:10', '17:30', '18:00', '18:20', '18:00', '18:10'), -- FROM PHOTO
  ('4454', '18:15', '18:30', '19:10', '19:25', '19:10', '19:15'), -- FROM PHOTO, CHECK LST start (database had 07:05)
  ('4455', '18:20', '18:40', '19:25', '19:45', '19:25', '19:35'), -- FROM PHOTO, CHECK 2nd storage start
  ('4456', '19:25', '19:45', '20:15', '20:30', '20:15', '20:20'),
  ('4457', '19:45', '20:00', '20:40', '20:50', '20:40', '20:45'),
  ('4458', '20:30', '20:50', '21:25', '21:40', '21:25', '21:30'),
  ('4459', '20:50', '21:10', '21:40', '22:00', '21:40', '21:50'),
  ('4460', '21:40', '22:00', '22:30', '22:50', '22:30', '22:40'),
  ('4461', '22:00', '22:20', '22:50', '23:10', '22:50', '23:00'),
  ('4462', '22:50', '23:10', '23:40', '00:00', '23:40', '23:50'), -- photo unclear for 1st storage start; kept = LST start 23:40 like every other batch
  ('4463', '23:10', '23:30', '00:00', '00:20', '00:00', '00:10'),
  ('4464', '00:00', '00:20', '01:00', '01:20', '01:00', '01:10'),
  ('4465', '00:20', '00:40', '01:30', '01:45', '01:30', '01:35'), -- photo: 2nd storage start 01:35
  ('4466', '01:20', '01:40', '02:10', '02:30', '02:10', '02:20'),
  ('4467', '01:45', '02:00', '02:30', '02:50', '02:30', '02:40'),
  ('4468', '02:30', '02:50', '03:20', '03:40', '03:20', '03:30'),
  ('4469', '02:50', '03:15', '03:40', '04:00', '03:40', '03:50'),
  ('4470', '03:40', '04:00', '04:35', '04:55', '04:35', '04:45'),
  ('4471', '04:00', '04:20', '05:00', '05:20', '05:00', '05:10'),
  ('4472', '04:55', '05:20', '06:10', '06:25', '06:10', '06:15'), -- photo: 2nd storage start 06:15
  ('4473', '05:20', '05:40', '06:20', '06:40', '06:20', '06:30'),
  ('4474', '06:25', '06:40', '07:15', '07:45', '07:15', '07:30'),
  ('4475', '06:40', '07:00', '07:40', '08:00', '07:40', '07:50')
)
update operator_shared_draft d
set data = jsonb_set(d.data, '{rows}', (
      select jsonb_agg(
        case
          when f.batch_no is not null then r || jsonb_build_object(
            'charge_start', f.charge_start,
            'charge_stop',  f.hs_start,
            'hs_start',     f.hs_start,
            'hs_stop',      f.lst_start,
            'lst_start',    f.lst_start,
            'lst_stop',     f.lst_stop,
            's1_start',     f.s1_start,
            's1_stop',      f.s2_start,
            's2_start',     f.s2_start,
            's2_stop',      '',
            'charge_tank',  case when (f.batch_no::int % 2) = 0 then 'Attrition-1st-1.6MT' else 'Attrition-2nd-1.2MT' end,
            'hs_tank',      case when (f.batch_no::int % 2) = 0 then 'Attrition-1st-1.6MT' else 'Attrition-2nd-1.2MT' end,
            'lst_tank',     'LST1/2',
            'finish_tank',  'FST 1/2')
          when r->>'batch_no' = '4476' then r || jsonb_build_object('finish_tank', 'FST 1/2')
          else r
        end order by ord)
      from jsonb_array_elements(d.data->'rows') with ordinality as t(r, ord)
      left join fix f on f.batch_no = r->>'batch_no'
    )),
    updated_at = now()
where d.section = 'batch_traceability' and d.log_date = '2026-11-28';

-- 3) check: should list 4436..4476 in order with the corrected times
select r->>'batch_no' b, r->>'charge_start' cs, r->>'charge_stop' ce, r->>'hs_stop' he,
       r->>'lst_start' ls, r->>'lst_stop' le, r->>'s1_start' s1, r->>'s1_stop' s1e, r->>'s2_start' s2, r->>'s2_stop' s2e,
       r->>'charge_tank' tank, r->>'finish_tank' fin
from operator_shared_draft d, jsonb_array_elements(d.data->'rows') r
where d.section='batch_traceability' and d.log_date='2026-11-28';


