-- ============================================================================
-- VERIFY TIMESTAMP DATA IN SUPABASE - SAFE READ-ONLY QUERIES
-- ============================================================================
-- These queries are 100% safe - they only READ data, never modify anything
-- ============================================================================

-- ============================================================================
-- QUERY 1: QUICKEST CHECK - See if timestamps exist in latest log
-- ============================================================================
-- RUN THIS FIRST to quickly verify timestamps are stored
SELECT 
  dryer_type,
  date,
  created_at,
  jsonb_pretty(log_rows->0) as first_hour_complete_data
FROM dryer_logs
WHERE created_at > NOW() - INTERVAL '30 days'
ORDER BY created_at DESC
LIMIT 1;

-- Expected output: Look for "timestamp": "09:26:25 pm" (or similar time format)
-- If you see this → timestamps ARE stored ✅
-- If timestamp is null or "" → timestamps are NOT stored ❌

-- ============================================================================
-- QUERY 2: Check how many records have timestamps in all 24 hours
-- ============================================================================
SELECT 
  id,
  dryer_type,
  date,
  created_at,
  array_length(log_rows, 1) as total_hours,
  -- Count how many hours have non-empty timestamps
  (SELECT COUNT(*) FROM jsonb_array_elements(log_rows) AS elem 
   WHERE elem->>'timestamp' IS NOT NULL AND elem->>'timestamp' != '') as hours_with_timestamp
FROM dryer_logs
WHERE created_at > NOW() - INTERVAL '30 days'
ORDER BY created_at DESC
LIMIT 10;

-- Expected: "hours_with_timestamp" should be close to "total_hours" (24)
-- If 24 of 24 hours have timestamps → perfect ✅
-- If only a few hours have timestamps → partial data 🟡
-- If 0 hours have timestamps → timestamps not being saved ❌

-- ============================================================================
-- QUERY 3: Show actual timestamp values from a specific date
-- ============================================================================
SELECT 
  dryer_type,
  date,
  created_at,
  log_rows->0->>'timestamp' as hour_08_00_timestamp,
  log_rows->1->>'timestamp' as hour_09_00_timestamp,
  log_rows->2->>'timestamp' as hour_10_00_timestamp,
  log_rows->3->>'timestamp' as hour_11_00_timestamp,
  log_rows->4->>'timestamp' as hour_12_00_timestamp
FROM dryer_logs
WHERE created_at > NOW() - INTERVAL '30 days'
ORDER BY created_at DESC
LIMIT 5;

-- Expected: Timestamps like "09:26:25 pm", "09:30:00 pm", etc.
-- If you see times → timestamps are stored ✅
-- If you see NULL or "" → not stored ❌

-- ============================================================================
-- QUERY 4: Check live draft data (hourly entries before "Save Log Sheet")
-- ============================================================================
SELECT 
  dryer_type,
  log_date,
  hour,
  operator,
  last_saved_at,
  values->>'timestamp' as timestamp_in_values,
  values->>'operator_name' as operator_name_in_values,
  (values->'__events' IS NOT NULL) as has_edit_history
FROM dryer_hourly_draft
WHERE log_date > CURRENT_DATE - INTERVAL '30 days'
ORDER BY last_saved_at DESC
LIMIT 20;

-- Expected: 
-- - timestamp_in_values: "09:26:25 pm" ✅
-- - operator_name_in_values: "John Doe" or similar ✅
-- - has_edit_history: true (means edits were tracked) ✅

-- ============================================================================
-- QUERY 5: Compare saved vs live data
-- ============================================================================
-- Shows what's in dryer_logs vs dryer_hourly_draft for same date/dryer
SELECT 
  'Saved (dryer_logs)' as source,
  date as the_date,
  dryer_type,
  COUNT(*) as count,
  COUNT(CASE WHEN log_rows IS NOT NULL THEN 1 END) as has_log_rows,
  COALESCE(MIN(created_at), 'N/A'::text) as earliest
FROM dryer_logs
WHERE created_at > NOW() - INTERVAL '30 days'
GROUP BY date, dryer_type

UNION ALL

SELECT 
  'Live (dryer_hourly_draft)' as source,
  log_date::text as the_date,
  dryer_type,
  COUNT(*) as count,
  COUNT(CASE WHEN values IS NOT NULL THEN 1 END) as has_values,
  COALESCE(MIN(last_saved_at), 'N/A'::text) as earliest
FROM dryer_hourly_draft
WHERE log_date > CURRENT_DATE - INTERVAL '30 days'
GROUP BY log_date, dryer_type
ORDER BY source DESC;

-- Shows distribution of saved vs live data
-- Should see many records in both if data is being saved regularly

-- ============================================================================
-- QUERY 6: Find the most recent entry with complete timestamp data
-- ============================================================================
SELECT 
  dryer_type,
  date,
  created_at,
  -- Extract timestamps from all 24 hours into an array
  array_agg(elem->>'timestamp') as all_timestamps,
  -- Count non-null timestamps
  COUNT(CASE WHEN elem->>'timestamp' IS NOT NULL THEN 1 END) as timestamp_count
FROM dryer_logs,
LATERAL jsonb_array_elements(log_rows) AS elem
WHERE created_at > NOW() - INTERVAL '30 days'
GROUP BY dryer_type, date, created_at
ORDER BY created_at DESC
LIMIT 5;

-- Shows all 24 timestamps in an array
-- Expected: Array like ["09:26:25 pm", "09:30:15 pm", "09:35:00 pm", ...]
-- If array is full of nulls → no timestamps ❌
-- If array has real times → timestamps are there ✅

-- ============================================================================
-- QUERY 7: Check data volume summary
-- ============================================================================
SELECT 
  'dryer_logs' as table_name,
  COUNT(*) as total_records,
  COUNT(CASE WHEN created_at > NOW() - INTERVAL '7 days' THEN 1 END) as last_7_days,
  COUNT(CASE WHEN created_at > NOW() - INTERVAL '30 days' THEN 1 END) as last_30_days,
  COALESCE(MAX(created_at), 'Never') as most_recent
FROM dryer_logs

UNION ALL

SELECT 
  'dryer_hourly_draft' as table_name,
  COUNT(*) as total_records,
  COUNT(CASE WHEN last_saved_at > NOW() - INTERVAL '7 days' THEN 1 END) as last_7_days,
  COUNT(CASE WHEN last_saved_at > NOW() - INTERVAL '30 days' THEN 1 END) as last_30_days,
  COALESCE(MAX(last_saved_at), 'Never') as most_recent
FROM dryer_hourly_draft;

-- Overview of how much data exists
-- Should show significant records if operators have been filling data

-- ============================================================================
-- HOW TO INTERPRET RESULTS:
-- ============================================================================
-- 
-- ✅ GOOD (Timestamps exist and are stored):
--    - Query 1: Timestamps like "09:26:25 pm" appear in output
--    - Query 2: Most hours show timestamp_count = 24 or close to 24
--    - Query 3: Timestamps visible in columns (not NULL)
--
-- 🟡 PARTIAL (Some data stored):
--    - Query 2: Only some records have all 24 timestamps
--    - Query 3: Mix of timestamps and NULL values
--
-- ❌ MISSING (Timestamps not stored):
--    - Query 1: "timestamp": null or "" appears
--    - Query 2: timestamp_count consistently 0
--    - Query 3: All timestamps are NULL
--
-- ============================================================================
-- HOW TO RUN THESE:
-- ============================================================================
--
-- 1. Go to: https://app.supabase.com
-- 2. Select your project
-- 3. Left sidebar → SQL Editor
-- 4. Click "New Query"
-- 5. Copy one query above
-- 6. Click "Run" (play button)
-- 7. Check results
--
-- ============================================================================
