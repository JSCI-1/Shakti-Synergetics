# How to Run SQL Queries in Supabase to Check Timestamp Data

## Step-by-Step Instructions

### Step 1: Open Supabase Dashboard
- Go to https://app.supabase.com
- Sign in to your account
- Select the **Nashik JSCI** project (or your project name)

### Step 2: Navigate to SQL Editor
- Look at the **left sidebar**
- Find **SQL Editor** (should be near Database, Auth, Storage)
- Click it

### Step 3: Create a New Query
- Click the **"New Query"** button (or "+" icon)
- A blank SQL editor will appear

### Step 4: Copy the Quickest Query
Copy this into the editor:

```sql
SELECT 
  dryer_type,
  date,
  created_at,
  jsonb_pretty(log_rows->0) as first_hour_data
FROM dryer_logs
WHERE created_at > NOW() - INTERVAL '30 days'
ORDER BY created_at DESC
LIMIT 1;
```

### Step 5: Run the Query
- Look for the **blue "Run"** button (play icon) in the top-right
- Click it
- Wait for results to load (1-3 seconds)

### Step 6: Check the Results

#### If you see this 👇 (GOOD - Timestamps ARE stored):
```json
{
  "timestamp": "09:26:25 pm",
  "operator_name": "Priyanka Raikwad Devskar",
  "temp_inlet": "180",
  "temp_outlet": "175",
  "kg_per_hr": "45.5",
  "batch_no": "4586 IP",
  ...
  "__events": [
    {
      "type": "save",
      "ts": "2026-12-01T09:26:25.123Z"
    }
  ]
}
```

**Result: Timestamps ARE in the database ✅**

---

#### If you see this 👇 (BAD - Timestamps are missing):
```json
{
  "timestamp": null,
  "operator_name": "John Doe",
  "temp_inlet": "180",
  "kg_per_hr": "45.5",
  ...
}
```

**Result: Timestamps are NOT being saved ❌**

---

## Alternative: Try Query 2 for a Quick Count

If Query 1 shows nothing, try this to see how much data exists:

```sql
SELECT 
  COUNT(*) as total_dryer_logs,
  COUNT(CASE WHEN log_rows IS NOT NULL THEN 1 END) as records_with_log_rows
FROM dryer_logs
WHERE created_at > NOW() - INTERVAL '30 days';
```

This shows:
- **total_dryer_logs**: How many log sheets exist in last 30 days
- **records_with_log_rows**: How many have hourly data

If both are 0 → no data saved yet  
If both are > 0 → data exists, run Query 1 to check timestamps

---

## Query 3: See ALL Hours' Timestamps at Once

```sql
SELECT 
  dryer_type,
  date,
  created_at,
  array_agg(elem->>'timestamp') as all_24_hour_timestamps
FROM dryer_logs,
LATERAL jsonb_array_elements(log_rows) AS elem
WHERE created_at > NOW() - INTERVAL '30 days'
GROUP BY dryer_type, date, created_at
ORDER BY created_at DESC
LIMIT 1;
```

**Output example (GOOD):**
```
all_24_hour_timestamps = [
  "09:26:25 pm",
  "09:30:00 pm",
  "09:35:15 pm",
  ... (more times)
]
```

If you see an array of times → timestamps ARE stored ✅

---

## What If Query Returns No Results?

If you run a query and see **"No results"** or **empty table**, it means:

1. **No data exists for that date range**, OR
2. **The table is empty**

Try running this to see if ANY data exists at all:

```sql
SELECT 
  COUNT(*) as total_logs,
  MAX(created_at) as most_recent_date
FROM dryer_logs;

SELECT 
  COUNT(*) as total_drafts,
  MAX(last_saved_at) as most_recent_save
FROM dryer_hourly_draft;
```

- If COUNT is 0 → operators haven't saved any logs yet
- If COUNT > 0 → data exists, check the dates

---

## Understanding the Data Structure

### dryer_logs table structure:
```
├─ id (unique identifier)
├─ dryer_type ('new' or 'old')
├─ date ('2026-12-01')
├─ created_at (when log was saved)
├─ operator (who saved it)
├─ log_rows (ARRAY of 24 hourly objects)
│  └─ log_rows[0] through log_rows[23]
│     ├─ timestamp ("09:26:25 pm")
│     ├─ operator_name ("John Doe")
│     ├─ temp_inlet ("180")
│     ├─ kg_per_hr ("45.5")
│     └─ __events ([{type: "save", ts: ISO}])
```

### dryer_hourly_draft table structure:
```
├─ dryer_type ('new' or 'old')
├─ log_date ('2026-12-01')
├─ hour ('08:00', '09:00', etc.)
├─ last_saved_at (ISO timestamp)
├─ operator (operator name)
└─ values (JSONB object)
   ├─ timestamp ("09:26:25 pm")
   ├─ operator_name ("John Doe")
   ├─ temp_inlet ("180")
   └─ __events (edit history)
```

---

## Common SQL Query Patterns

### Get the LATEST log sheet:
```sql
SELECT * FROM dryer_logs ORDER BY created_at DESC LIMIT 1;
```

### Get logs from a specific date:
```sql
SELECT * FROM dryer_logs WHERE date = '2026-12-01';
```

### Get logs from specific dryer:
```sql
SELECT * FROM dryer_logs WHERE dryer_type = 'new';
```

### Get all recent drafts:
```sql
SELECT * FROM dryer_hourly_draft ORDER BY last_saved_at DESC LIMIT 20;
```

### Check if a specific hour has data:
```sql
SELECT * FROM dryer_hourly_draft 
WHERE dryer_type = 'new' 
  AND log_date = '2026-12-01' 
  AND hour = '09:00';
```

---

## If Timestamps Are Missing - Root Cause Check

If your queries show timestamps are NULL or missing, run this to find why:

```sql
-- Check if the FUNCTION that creates timestamps is working
-- by looking at the values JSONB structure

SELECT 
  dryer_type,
  log_date,
  hour,
  values as complete_values_object
FROM dryer_hourly_draft
WHERE log_date > CURRENT_DATE - INTERVAL '7 days'
LIMIT 1;
```

Look at the output:
- If `"timestamp": "09:26:25 pm"` is in `values` → function IS working, issue is in display
- If `"timestamp": null` or missing → function is NOT working, issue is in save logic

---

## Share Results With Me

When you run these queries, share:

1. **Query used** (which number, e.g., "Query 1")
2. **Number of rows returned** (e.g., "1 row")
3. **Sample output** (copy-paste first row or two)

Example response:
```
Query 1 returned 1 row:
- dryer_type: new
- date: 2026-12-01
- created_at: 2026-12-01 10:30:00+00
- first_hour_data: {"timestamp": "09:26:25 pm", "operator_name": "John", ...}
```

This will help me know exactly what data is stored and why timestamps aren't displaying in the UI!

---

## Quick Decision Tree

```
Run Query 1:
├─ See "timestamp": "09:26:25 pm" ?
│  └─ YES → Timestamps ARE stored, issue is DISPLAY logic ✅
│
└─ See "timestamp": null ?
   └─ YES → Timestamps are NOT stored, issue is SAVE logic ❌

If Query 1 returns no results:
├─ Run data count query above
│  ├─ COUNT = 0 → No data saved yet
│  └─ COUNT > 0 → Data exists, adjust date range in Query 1
```

---

That's it! These queries will definitively tell us if timestamps are in the database.
