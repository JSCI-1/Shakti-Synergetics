# QC Finished Goods — FINAL apply steps (data-safe)

Everything below is Finished Goods only. Raw Material, In-Process, Dryer,
Thermopack, and Slurry are never touched. **No existing sheet data is deleted at
any point** — the one-time rebuild ARCHIVES the old tab (renames it) and
re-populates a fresh tab from the durable outbox, so every prior record is
preserved and recoverable.

## What these changes do
1. FG sheet column **"Time" → "Batch Start Time"**, and a **new "Batch End Time"**
   column immediately after it.
2. **Moisture Content** becomes repeated, timestamped readings stacked in its
   single cell (`#1  <result>`, `#2  <result>`, … each with its own IST time) —
   exactly like the Wet/Dry Sieve readings already work.
3. Every reading time renders in IST (fixes the stray morning-time bug).

## Why a rebuild is required (and why it is safe)
Adding "Batch End Time" INSERTS a column into the Finished Goods identity block,
so every column to its right shifts by one. `ensureHeader_` only fills blank
trailing header cells — it never shifts existing data — so writing the new
layout straight onto the old sheet would misalign old rows. The project's
standard fix, `rebuildFinishedGoodsTab()`, avoids that by:
  - renaming the current "Finished Goods" tab to "Finished Goods (archived <ts>)"
    (NOT deleting it — your data stays there), and
  - creating a fresh "Finished Goods" tab, then replaying every FG record into it
    from the outbox.

Honest note on OLD records: records saved before these features re-populate with
everything they had, but "Batch End Time" stays blank and Moisture shows its
single old value (they never had an end time or multiple moisture readings). New
records get the full behavior. Nothing is fabricated; nothing is lost.

---

## STEP 1 — Run the SQL migrations (Supabase → SQL Editor)
Run each once, in order. All are additive / re-runnable.

1. `supabase/migrations/038_qc_fg_moisture_readings.sql`
   → creates `qc_fg_moisture_readings` (live moisture feed) + its trigger.
2. `supabase/migrations/039_qc_activity_batch_date_dryer_grade_unique.sql`
   → Production → Activity: one live row per (Dryer, Date, Grade, Batch No.).

Quick verify:
```sql
select tgname from pg_trigger
 where tgname = 'trg_sheets_sync_qc_fg_moisture_readings';          -- 1 row
select conname from pg_constraint
 where conname = 'qc_activity_draft_dryer_log_date_grade_batch_no_key';  -- 1 row
```

## STEP 2 — Replace the QC Apps Script
Paste the whole `supabase/google_sheets/apps-script/Code.gs` over your existing
QC Apps Script project (or `clasp push`). It preserves all Script Properties, the
single `syncTick` trigger, RM/IP/FG/Dryer routing, dedup, retry, and formatting.
`appsscript.json` is unchanged. Do NOT redeploy the Edge Functions.

> This is the SAME Apps Script that also handles Dryer — only QC Finished Goods
> logic changed; Dryer code paths are untouched.

## STEP 3 — Rebuild the Finished Goods tab (one time, data-safe)
1. Apps Script editor → run **`rebuildFinishedGoodsTab()`**.
   (Archives the old tab, creates the fresh tab, turns on one-time replay.)
2. Supabase SQL Editor → run:
   ```sql
   select sheets_sync_requeue_qc_fg();
   ```
   Within ~1 minute every FG record re-populates the new tab.
3. Apps Script editor → once the new tab looks correct, run **`clearReplayFlag()`**,
   then delete the archived "Finished Goods (archived …)" tab manually (only after
   you have confirmed the new tab).

## STEP 4 — Deploy the website
Rebuild/redeploy the frontend (or it's already live on `npm run dev`). The
website now sends `end_time`, `fg_moisture_log`, per-reading timestamps, and
live-syncs moisture/sieve readings.

---

## Verify
- FG sheet shows **Batch Start Time** then **Batch End Time**; old rows keep their
  start time, end time blank; new rows show both.
- Record several Moisture readings for a batch → the Moisture Content cell stacks
  `#1 …`, `#2 …` with each reading's own IST time, updating live (no
  Print/Download needed), no duplicates, deletions reflected.
- Afternoon readings show afternoon times (no stray morning time).
- All old FG rows are present in the new tab; the archived tab still holds the
  originals until you delete it.

## Rollback (if ever needed)
Nothing is destroyed, so rollback is simply: rename the archived
"Finished Goods (archived …)" tab back to "Finished Goods" (after deleting the
new one). The source data in Supabase is untouched throughout.
