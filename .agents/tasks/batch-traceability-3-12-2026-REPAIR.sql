-- ============================================================================
-- BATCH TRACEABILITY RECORDS - DATE 3/12/2026
-- REPAIR SCRIPT - RESTORE FROM CORRECT DATA
-- ============================================================================
-- SOURCE: Correct batch traceability data provided by user
-- SAFETY: Run ONLY when no operator has Batch Traceability open for 3/12/2026

-- ============================================================================
-- STEP 1: BACKUP - Create backup of original corrupted data
-- ============================================================================
CREATE TABLE IF NOT EXISTS batch_traceability_backup_20261203 AS
  SELECT * FROM batch_traceability 
  WHERE date = '2026-12-03';

-- ============================================================================
-- STEP 2: REPAIR - Delete the corrupted record(s) for 3/12/2026
-- ============================================================================
DELETE FROM batch_traceability WHERE date = '2026-12-03';

-- ============================================================================
-- STEP 3: INSERT - Create new clean record with correct data
-- ============================================================================
INSERT INTO batch_traceability (date, rows, checked_by, approved_by, created_at)
SELECT 
  '2026-12-03'::date as date,
  jsonb_agg(jsonb_build_object(
    'batch_no', f.batch_no,
    'charge_start', f.charge_start,
    'charge_stop', f.charge_stop,
    'charge_tank', f.charge_tank,
    'hs_start', f.hs_start,
    'hs_stop', f.hs_stop,
    'hs_tank', f.hs_tank,
    'lst_start', f.lst_start,
    'lst_stop', f.lst_stop,
    'lst_tank', 'LST 1/2',
    's1_start', f.s1_start,
    's1_stop', f.s1_stop,
    's2_start', f.s2_start,
    's2_stop', f.s2_stop,
    'finish_tank', 'FST 1/2',
    'batch_ref', '',
    'notes', ''
  ) ORDER BY (f.batch_no::int)) as rows,
  'Kiro Auto-Repair' as checked_by,
  'System' as approved_by,
  NOW() as created_at
FROM (VALUES
  ('4630', '07:30 AM', '07:50 AM', '2nd attrition mill -- 1.2 MT', '07:50 AM', '08:20 AM', '2nd attrition mill -- 1.2 MT', '08:20 AM', '08:50 AM', '08:20 AM', '08:30 AM', '08:30 AM', '08:45 AM'),
  ('4631', '07:45 AM', '08:00 AM', '1st attrition mill -- 1.6 MT', '08:00 AM', '08:40 AM', '1st attrition mill -- 1.6 MT', '08:40 AM', '09:00 AM', '08:40 AM', '08:50 AM', '08:50 AM', '09:00 AM'),
  ('4632', '08:50 AM', '09:10 AM', '2nd attrition mill -- 1.2 MT', '09:10 AM', '09:50 AM', '2nd attrition mill -- 1.2 MT', '09:50 AM', '10:10 AM', '09:50 AM', '10:00 AM', '10:00 AM', '10:20 AM'),
  ('4633', '09:00 AM', '09:15 AM', '1st attrition mill -- 1.6 MT', '09:15 AM', '10:00 AM', '1st attrition mill -- 1.6 MT', '10:00 AM', '10:15 AM', '10:00 AM', '10:05 AM', '10:05 AM', '10:20 AM'),
  ('4634', '10:10 AM', '10:25 AM', '2nd attrition mill -- 1.2 MT', '10:25 AM', '11:05 AM', '2nd attrition mill -- 1.2 MT', '11:05 AM', '11:20 AM', '11:05 AM', '11:10 AM', '11:10 AM', '11:20 AM'),
  ('4635', '10:15 AM', '10:30 AM', '1st attrition mill -- 1.6 MT', '10:30 AM', '11:10 AM', '1st attrition mill -- 1.6 MT', '11:10 AM', '11:35 AM', '11:10 AM', '11:20 AM', '11:20 AM', '11:40 AM'),
  ('4636', '11:20 AM', '11:40 AM', '2nd attrition mill -- 1.2 MT', '11:40 AM', '12:25 PM', '2nd attrition mill -- 1.2 MT', '12:25 PM', '12:45 PM', '12:25 PM', '12:35 PM', '12:35 PM', '12:50 PM'),
  ('4637', '11:35 AM', '11:50 AM', '1st attrition mill -- 1.6 MT', '11:50 AM', '12:30 PM', '1st attrition mill -- 1.6 MT', '12:30 PM', '12:50 PM', '12:30 PM', '12:40 PM', '12:40 PM', '12:50 PM'),
  ('4638', '11:40 AM', '12:20 PM', 'HST 2nd -- 6 MT', '12:20 PM', '12:50 PM', 'HST 2nd -- 6 MT', '12:50 PM', '01:30 PM', '12:50 PM', '01:10 PM', '01:10 PM', '01:30 PM'),
  ('4639', '12:45 PM', '01:00 PM', '2nd attrition mill -- 1.2 MT', '01:00 PM', '01:40 PM', '2nd attrition mill -- 1.2 MT', '01:40 PM', '02:00 PM', '01:40 PM', '01:50 PM', '01:50 PM', '02:05 PM'),
  ('4640', '12:50 PM', '01:10 PM', '1st attrition mill -- 1.6 MT', '01:10 PM', '01:50 PM', '1st attrition mill -- 1.6 MT', '01:50 PM', '02:15 PM', '01:50 PM', '02:00 PM', '02:00 PM', '02:10 PM'),
  ('4641', '02:15 PM', '02:30 PM', '1st attrition mill -- 1.6 MT', '02:30 PM', '03:10 PM', '1st attrition mill -- 1.6 MT', '03:10 PM', '03:35 PM', '03:10 PM', '03:20 PM', '03:20 PM', '03:40 PM'),
  ('4642', '03:35 PM', '04:00 PM', '1st attrition mill -- 1.6 MT', '04:00 PM', '04:30 PM', '1st attrition mill -- 1.6 MT', '04:30 PM', '05:50 PM', '04:30 PM', '04:40 PM', '04:40 PM', '04:55 PM'),
  ('4643', '04:50 PM', '05:10 PM', '1st attrition mill -- 1.6 MT', '05:10 PM', '05:45 PM', '1st attrition mill -- 1.6 MT', '05:45 PM', '06:00 PM', '05:45 PM', '05:55 PM', '05:55 PM', '06:05 PM'),
  ('4644', '05:00 PM', '05:40 PM', 'HST 2nd -- 6 MT', '05:40 PM', '06:10 PM', 'HST 2nd -- 6 MT', '06:10 PM', '06:30 PM', '06:10 PM', '06:20 PM', '06:20 PM', '06:40 PM'),
  ('4645', '06:00 PM', '06:20 PM', '1st attrition mill -- 1.6 MT', '06:20 PM', '06:50 PM', '1st attrition mill -- 1.6 MT', '06:50 PM', '07:20 PM', '06:50 PM', '07:10 PM', '07:10 PM', '07:25 PM'),
  ('4646', '06:10 PM', '06:30 PM', '2nd attrition mill -- 1.2 MT', '06:30 PM', '07:10 PM', '2nd attrition mill -- 1.2 MT', '07:10 PM', '07:30 PM', '07:10 PM', '07:20 PM', '07:20 PM', '07:30 PM'),
  ('4647', '07:20 PM', '07:45 PM', '1st attrition mill -- 1.6 MT', '07:45 PM', '09:30 PM', '1st attrition mill -- 1.6 MT', '09:30 PM', '10:00 PM', '09:30 PM', '09:45 PM', '09:45 PM', '10:05 PM'),
  ('4648', '07:30 PM', '08:00 PM', '2nd attrition mill -- 1.2 MT', '08:00 PM', '09:35 PM', '2nd attrition mill -- 1.2 MT', '09:35 PM', '10:00 PM', '09:35 PM', '09:50 PM', '09:50 PM', '10:05 PM'),
  ('4649', '10:00 PM', '10:25 PM', '2nd attrition mill -- 1.2 MT', '10:25 PM', '11:10 PM', '2nd attrition mill -- 1.2 MT', '11:10 PM', '11:30 PM', '11:10 PM', '11:20 PM', '11:20 PM', '11:30 PM'),
  ('4650', '10:00 PM', '10:30 PM', '2nd attrition mill -- 1.2 MT', '10:30 PM', '11:20 PM', '2nd attrition mill -- 1.2 MT', '11:20 PM', '11:40 PM', '11:20 PM', '11:30 PM', '11:30 PM', '11:50 PM'),
  ('4651', '10:30 PM', '11:00 PM', '1st attrition mill -- 1.6 MT', '11:00 PM', '11:40 PM', '1st attrition mill -- 1.6 MT', '11:40 PM', '12:00 AM', '11:40 PM', '11:50 PM', '11:50 PM', '12:05 AM'),
  ('4652', '11:40 PM', '12:05 AM', '2nd attrition mill -- 1.2 MT', '12:05 AM', '12:50 AM', '2nd attrition mill -- 1.2 MT', '12:50 AM', '01:15 AM', '12:50 AM', '01:00 AM', '01:00 AM', '01:10 AM'),
  ('4653', '12:05 AM', '12:25 AM', '1st attrition mill -- 1.6 MT', '12:25 AM', '01:30 AM', '1st attrition mill -- 1.6 MT', '01:30 AM', '01:55 AM', '01:30 AM', '01:40 AM', '01:40 AM', '02:00 AM'),
  ('4654', '01:15 AM', '01:50 AM', '2nd attrition mill -- 1.2 MT', '01:50 AM', '02:40 AM', '2nd attrition mill -- 1.2 MT', '02:40 AM', '03:00 AM', '02:40 AM', '02:50 AM', '02:50 AM', '03:05 AM'),
  ('4655', '01:55 AM', '02:20 AM', '1st attrition mill -- 1.6 MT', '02:20 AM', '03:10 AM', '1st attrition mill -- 1.6 MT', '03:10 AM', '03:30 AM', '03:10 AM', '03:20 AM', '03:20 AM', '03:30 AM'),
  ('4656', '03:00 AM', '03:25 AM', '2nd attrition mill -- 1.2 MT', '03:25 AM', '04:15 AM', '2nd attrition mill -- 1.2 MT', '04:15 AM', '04:35 AM', '04:15 AM', '04:25 AM', '04:25 AM', '04:45 AM'),
  ('4657', '03:30 AM', '04:00 AM', '1st attrition mill -- 1.6 MT', '04:00 AM', '04:50 AM', '1st attrition mill -- 1.6 MT', '04:50 AM', '05:10 AM', '04:50 AM', '05:00 AM', '05:00 AM', '05:15 AM'),
  ('4658', '04:35 AM', '05:00 AM', '2nd attrition mill -- 1.2 MT', '05:00 AM', '05:50 AM', '2nd attrition mill -- 1.2 MT', '05:50 AM', '06:10 AM', '05:50 AM', '06:00 AM', '06:00 AM', '06:10 AM')
  
) AS f(batch_no, charge_start, charge_stop, charge_tank, hs_start, hs_stop, hs_tank, lst_start, lst_stop, s1_start, s1_stop, s2_start, s2_stop);

-- ============================================================================
-- STEP 4: VERIFY - Check the repaired data
-- ============================================================================
SELECT 
  r->>'batch_no' as batch_no,
  r->>'charge_start' as charge_start,
  r->>'charge_stop' as charge_stop,
  r->>'charge_tank' as charge_tank,
  r->>'hs_start' as hs_start,
  r->>'hs_stop' as hs_stop,
  r->>'hs_tank' as hs_tank,
  r->>'lst_start' as lst_start,
  r->>'lst_stop' as lst_stop,
  r->>'s1_start' as s1_start,
  r->>'s1_stop' as s1_stop,
  r->>'s2_start' as s2_start,
  r->>'s2_stop' as s2_stop,
  r->>'finish_tank' as finish_tank
FROM batch_traceability bt, 
     jsonb_array_elements(bt.rows) r
WHERE bt.date = '2026-12-03'
ORDER BY (r->>'batch_no')::int;

-- Expected count: exactly 29 rows
SELECT COUNT(*) as total_batches_repaired
FROM batch_traceability bt, 
     jsonb_array_elements(bt.rows) r
WHERE bt.date = '2026-12-03';

-- Check for any duplicates (should be 0)
SELECT 
  r->>'batch_no' as batch_no,
  COUNT(*) as duplicate_count
FROM batch_traceability bt, 
     jsonb_array_elements(bt.rows) r
WHERE bt.date = '2026-12-03'
GROUP BY r->>'batch_no'
HAVING COUNT(*) > 1;

