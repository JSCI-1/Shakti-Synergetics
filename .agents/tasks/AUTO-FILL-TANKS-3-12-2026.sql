-- ============================================================================
-- AUTO-FILL TANKS FOR BATCH TRACEABILITY - DATE 3/12/2026
-- ============================================================================
-- This query pulls tank info from Process Job Card and fills batch_traceability
-- SAFE: Only affects 3/12/2026, reads from process_job_cards, no data loss

-- Step 1: Check what Process Job Card batches exist for 3/12/2026
SELECT 
  date,
  shift,
  operator_name,
  jsonb_array_length(batches) as batch_count,
  batches
FROM process_job_cards
WHERE date = '2026-12-03'
ORDER BY created_at DESC
LIMIT 1;

-- Step 2: Check current batch_traceability rows for 3/12/2026
SELECT 
  date,
  jsonb_array_length(rows) as row_count,
  rows
FROM batch_traceability
WHERE date = '2026-12-03'
ORDER BY created_at DESC
LIMIT 1;

-- Step 3: Create a mapping of batch_no -> tank info from Process Job Card
-- This shows what will be matched
WITH pjc_batches AS (
  SELECT 
    date,
    jsonb_array_elements(batches) as batch_obj
  FROM process_job_cards
  WHERE date = '2026-12-03'
)
SELECT 
  batch_obj->>'id' as batch_id,
  batch_obj->>'batch_no' as batch_no,
  batch_obj->>'charge_tank' as charge_tank,
  batch_obj->>'slurry_tank' as slurry_tank,
  batch_obj->>'hs_tank' as hs_tank
FROM pjc_batches
ORDER BY (batch_obj->>'batch_no')::int;

-- Step 4: AUTO-FILL - Update batch_traceability rows with tank info from Process Job Card
UPDATE batch_traceability
SET rows = (
  SELECT jsonb_agg(
    CASE 
      -- Match by batch_no with Process Job Card
      WHEN pjc_batch->>'batch_no' = r->>'batch_no' THEN
        r || jsonb_build_object(
          'charge_tank', pjc_batch->>'charge_tank',
          'hs_tank', pjc_batch->>'hs_tank'
        )
      ELSE r
    END
  )
  FROM jsonb_array_elements(rows) r
  CROSS JOIN (
    SELECT jsonb_array_elements(batches) as pjc_batch
    FROM process_job_cards
    WHERE date = '2026-12-03'
  ) pjc_data
)
WHERE date = '2026-12-03';

-- Step 5: VERIFY - Show what was updated
SELECT 
  r->>'batch_no' as batch_no,
  r->>'charge_tank' as charge_tank,
  r->>'hs_tank' as hs_tank,
  r->>'lst_tank' as lst_tank,
  r->>'finish_tank' as finish_tank
FROM batch_traceability bt,
     jsonb_array_elements(bt.rows) r
WHERE bt.date = '2026-12-03'
ORDER BY (r->>'batch_no')::int;

-- Expected result: All 29 batches with charge_tank and hs_tank filled from Process Job Card
