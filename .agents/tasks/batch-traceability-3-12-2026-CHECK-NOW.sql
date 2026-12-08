-- Check what's currently in the table
SELECT 
  section,
  log_date,
  jsonb_array_length(data->'rows') as row_count,
  data
FROM operator_shared_draft
WHERE section = 'batch_traceability' AND log_date = '2026-12-03';
