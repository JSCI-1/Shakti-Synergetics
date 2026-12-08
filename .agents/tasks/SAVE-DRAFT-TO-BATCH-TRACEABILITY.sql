-- Copy data from operator_shared_draft to batch_traceability table
-- This makes it "saved" so the app loads it as final data

INSERT INTO batch_traceability (date, rows, checked_by, approved_by, created_at)
SELECT 
  log_date::date as date,
  data->'rows' as rows,
  data->>'checked_by' as checked_by,
  data->>'approved_by' as approved_by,
  NOW() as created_at
FROM operator_shared_draft
WHERE section = 'batch_traceability' AND log_date = '2026-12-03'
ON CONFLICT DO NOTHING;

-- VERIFY
SELECT 
  date,
  jsonb_array_length(rows) as row_count,
  created_at
FROM batch_traceability
WHERE date = '2026-12-03';
