-- Check if tank data is actually saved in batch_traceability for 3/12/2026
SELECT 
  r->>'batch_no' as batch_no,
  r->>'charge_tank' as charge_tank,
  r->>'hs_tank' as hs_tank,
  r->>'lst_tank' as lst_tank,
  r->>'finish_tank' as finish_tank,
  r->>'charge_start' as charge_start,
  r->>'charge_stop' as charge_stop
FROM batch_traceability bt,
     jsonb_array_elements(bt.rows) r
WHERE bt.date = '2026-12-03'
ORDER BY (r->>'batch_no')::int
LIMIT 5;
