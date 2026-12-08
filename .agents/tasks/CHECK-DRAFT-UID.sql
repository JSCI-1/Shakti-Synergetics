-- Check if uid column exists and what uid is in the draft
SELECT 
  id,
  section,
  log_date,
  uid,
  jsonb_array_length(data->'rows') as row_count,
  updated_at
FROM operator_shared_draft
WHERE section = 'batch_traceability' AND log_date = '2026-12-03';
