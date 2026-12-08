-- ============================================================================
-- BATCH TRACEABILITY RECORDS - DATE 3/12/2026
-- CHECK CURRENT STATE (LIVE DRAFT DATA)
-- ============================================================================
-- The data is in operator_shared_draft (unsaved live draft), not batch_traceability

-- 1) Check if data exists in LIVE DRAFT for 3/12/2026
SELECT 
  section,
  log_date,
  jsonb_array_length(data->'rows') as row_count,
  updated_at,
  data
FROM operator_shared_draft
WHERE section = 'batch_traceability' 
  AND log_date = '2026-12-03'
ORDER BY updated_at DESC;

-- 2) Check if there are multiple rows for the same date (should be only 1)
SELECT date, COUNT(*) as record_count, id, created_at
FROM batch_traceability
WHERE date = '2026-12-03'
GROUP BY date, id, created_at
ORDER BY created_at;

-- 3) Examine the actual batch data - show all rows with their batch numbers
SELECT 
  id,
  date,
  created_at,
  jsonb_array_length(rows) as row_count,
  rows
FROM batch_traceability
WHERE date = '2026-12-03'
ORDER BY created_at DESC;

-- 4) Expand the JSON rows to see each batch individually
SELECT 
  bt.id,
  bt.date,
  bt.created_at,
  r->>'batch_no' as batch_no,
  r->>'charge_start' as charge_start,
  r->>'charge_stop' as charge_stop,
  r->>'charge_tank' as charge_tank,
  r->>'hs_start' as hs_start,
  r->>'hs_stop' as hs_stop,
  r->>'hs_tank' as hs_tank,
  r->>'lst_start' as lst_start,
  r->>'lst_stop' as lst_stop,
  r->>'lst_tank' as lst_tank,
  r->>'s1_start' as s1_start,
  r->>'s1_stop' as s1_stop,
  r->>'s2_start' as s2_start,
  r->>'s2_stop' as s2_stop,
  r->>'finish_tank' as finish_tank,
  r
FROM batch_traceability bt, 
     jsonb_array_elements(bt.rows) r
WHERE bt.date = '2026-12-03'
ORDER BY bt.created_at, (r->>'batch_no')::int;

-- 5) Find duplicate batch numbers within same date record
SELECT 
  bt.id,
  r->>'batch_no' as batch_no,
  COUNT(*) as duplicate_count,
  jsonb_agg(r) as all_duplicates
FROM batch_traceability bt, 
     jsonb_array_elements(bt.rows) r
WHERE bt.date = '2026-12-03'
GROUP BY bt.id, r->>'batch_no'
HAVING COUNT(*) > 1
ORDER BY (r->>'batch_no')::int;

-- 6) Find rows without batch numbers (orphaned/empty rows)
SELECT 
  bt.id,
  bt.date,
  COUNT(*) as empty_rows_count,
  jsonb_agg(r) as empty_rows
FROM batch_traceability bt, 
     jsonb_array_elements(bt.rows) r
WHERE bt.date = '2026-12-03'
  AND (r->>'batch_no' = '' OR r->>'batch_no' IS NULL)
GROUP BY bt.id, bt.date;

-- 7) Summary: What batches are in the current data?
SELECT 
  COALESCE(r->>'batch_no', '(empty)') as batch_no,
  COUNT(*) as occurrences
FROM batch_traceability bt, 
     jsonb_array_elements(bt.rows) r
WHERE bt.date = '2026-12-03'
GROUP BY r->>'batch_no'
ORDER BY (r->>'batch_no')::int;

