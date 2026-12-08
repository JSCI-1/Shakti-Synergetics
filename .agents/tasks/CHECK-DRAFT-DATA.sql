-- Check if data exists in operator_shared_draft for 3/12/2026
SELECT 
  section,
  log_date,
  jsonb_array_length(data->'rows') as row_count,
  updated_at
FROM operator_shared_draft
WHERE section = 'batch_traceability' AND log_date = '2026-12-03';

-- Check if data exists in batch_traceability for 3/12/2026
SELECT 
  date,
  jsonb_array_length(rows) as row_count,
  created_at
FROM batch_traceability
WHERE date = '2026-12-03';
