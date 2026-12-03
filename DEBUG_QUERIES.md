# Safe SQL Queries to Verify Timestamp Data in Supabase

## Query 1: Check Recent Dryer Logs (Safe - Read Only)
```sql
SELECT 
  id,
  dryer_type,
  date,
  created_at,
  operator,
  log_rows::text as log_rows_preview
FROM dryer_logs
WHERE created_at > NOW() - INTERVAL '30 days'
ORDER BY created_at DESC
LIMIT 5;
```

**What it shows:**
- Recent 5 dryer log sheets from the last 30 days
- `log_rows_preview` shows first 1000 chars of the JSON array
- Helps verify if `log_rows` contains data

---

## Query 2: Check Specific Log Row Structure (Safe - Read Only)
```sql
SELECT 
  id,
  dryer_type,
  date,
  created_at,
  -- Extract just the first hourly row to see its structure
  log_rows->0 as first_hour_row
FROM dryer_logs
WHERE created_at > NOW() - INTERVAL '30 days'
  AND dryer_type = 'new'
ORDER BY created_at DESC
LIMIT 3;
```

**What it shows:**
- The structure of the first hourly entry (08:00)
- Shows all fields including `timestamp`, `operator_name`, `__events`, etc.
- Replace `'new'` with `'old'` to check the old dryer

---

## Query 3: Check if Timestamps Exist in Log Rows (Safe - Read Only)
```sql
SELECT 
  dryer_type,
  date,
  created_at,
  -- Extract timestamp from each hour and show if they exist
  COUNT(CASE WHEN log_rows->i->>'timestamp' IS NOT NULL 
        AND log_rows->i->>'timestamp' != '' THEN 1 END) as hours_with_timestamp,
  -- Example: show timestamps from first 3 hours
  log_rows->0->>'timestamp' as hour_08_timestamp,
  log_rows->1->>'timestamp' as hour_09_timestamp,
  log_rows->2->>'timestamp' as hour_10_timestamp
FROM dryer_logs
WHERE created_at > NOW() - INTERVAL '30 days'
ORDER BY created_at DESC
LIMIT 10;
```

**What it shows:**
- How many hourly entries have timestamps
- Actual timestamp values from first 3 hours (08:00, 09:00, 10:00)
- If values are NULL or empty, the data might not be saved

---

## Query 4: Check Dryer Hourly Draft (Live Data - Safe - Read Only)
```sql
SELECT 
  dryer_type,
  log_date,
  hour,
  operator,
  last_saved_at,
  -- Show the timestamp from values JSONB
  values->>'timestamp' as row_timestamp,
  -- Show if edit history exists
  (values->'__events' IS NOT NULL) as has_edit_history
FROM dryer_hourly_draft
WHERE log_date > CURRENT_DATE - INTERVAL '30 days'
ORDER BY last_saved_at DESC
LIMIT 20;
```

**What it shows:**
- Recent hourly draft entries from the last 30 days
- `row_timestamp` - the display timestamp stored in values
- `last_saved_at` - the ISO timestamp of when it was saved
- If `has_edit_history` is true, edit tracking is working

---

## Query 5: Check Specific Date (Most Useful - Safe - Read Only)
```sql
SELECT 
  dryer_type,
  date,
  created_at,
  -- Show the full first hourly record as JSON
  jsonb_pretty(log_rows->0) as first_hour_complete_data
FROM dryer_logs
WHERE date = '2026-12-01'  -- Change to the date you want to check
  AND dryer_type = 'new'
LIMIT 1;
```

**What it shows:**
- The complete first hourly entry with all fields including timestamp
- Shows the exact structure stored
- Change the date to check specific days

---

## Query 6: Count Data Summary (Safe - Read Only)
```sql
SELECT 
  'dryer_logs' as table_name,
  COUNT(*) as total_records,
  COUNT(CASE WHEN created_at > NOW() - INTERVAL '30 days' THEN 1 END) as last_30_days,
  COUNT(CASE WHEN created_at > NOW() - INTERVAL '7 days' THEN 1 END) as last_7_days
FROM dryer_logs
UNION ALL
SELECT 
  'dryer_hourly_draft' as table_name,
  COUNT(*) as total_records,
  COUNT(CASE WHEN last_saved_at > NOW() - INTERVAL '30 days' THEN 1 END) as last_30_days,
  COUNT(CASE WHEN last_saved_at > NOW() - INTERVAL '7 days' THEN 1 END) as last_7_days
FROM dryer_hourly_draft;
```

**What it shows:**
- Summary of how much data is stored
- Breakdown by time period
- Helps verify data exists

---

## How to Run These in Supabase:

1. Go to **Supabase Dashboard**
2. Click **SQL Editor** (left sidebar)
3. Click **New Query**
4. Copy and paste one of the queries above
5. Click **Run** (play button)
6. View results

---

## What to Look For:

✅ **Good signs:**
- `log_rows` column contains data (not NULL)
- `timestamp` field has values like `"09:26:25 pm"` or `"02:15:30 am"`
- `last_saved_at` has ISO timestamps like `"2026-12-01T09:26:25.123Z"`
- Multiple hours have data (not just empty rows)

❌ **Problem signs:**
- `log_rows` is NULL or empty array `[]`
- `timestamp` is NULL or empty string `""`
- Only a few hours have data, rest are empty

---

## Example Output (What You Should See):

```
Row 1:
├─ dryer_type: 'new'
├─ date: '2026-12-01'
├─ created_at: 2026-12-01 10:30:00+00
├─ first_hour_row:
│  ├─ timestamp: "09:26:25 pm"
│  ├─ operator_name: "Priyanka Raikwad Devskar"
│  ├─ temp_inlet: "180"
│  ├─ kg_per_hr: "45.5"
│  └─ __events: [{type: "save", ts: "2026-12-01T09:26:25Z"}]
```

This shows timestamps ARE stored and available.

---

## If Timestamps Are Missing:

If you run these queries and find that `timestamp` is NULL or empty, that's the root cause. In that case, we'd need to:

1. Check how the DryerSection is saving the timestamp
2. Verify the `stamp12hr()` function is working
3. Check if `values.timestamp` is being populated before UPSERT

Let me know what the queries return!
