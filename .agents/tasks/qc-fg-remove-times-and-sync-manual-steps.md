# QC Finished Goods — Remove Batch Start/End Time + Sync new grade fields (data-safe, manual)

**Scope: Quality Control → Finished Goods ONLY.** Raw Material, In-Process,
**Dryer**, Thermopack, and Slurry are never touched. The Apps Script is the
**combined** script that also drives the **Dryer** spreadsheet — none of the
steps below open, rebuild, or modify the Dryer book or any Dryer tab. **No
existing sheet data is deleted at any point.** Every rebuild **archives** the old
tab (renames it) and re-populates a fresh tab by replaying the durable records,
so every prior record is preserved and recoverable until you delete the archive
yourself.

---

## What changed (code)
1. **Removed "Batch Start Time" and "Batch End Time"** from Finished Goods
   entirely — the two input fields, the save payload, the save validation, and
   the sheet identity columns.
2. **Removed "Sample Time"** from **Production → Activity** (the live QC card). It
   was fed by the FG Batch Start Time; both the write and the display are gone.
3. **New per-grade FG fields** already added to the grades now flow into the
   sheet automatically. The FG sheet columns are **derived** by the Apps Script
   from the per-grade field catalog (`QC_FIELDS_FG` + `FG_GRADE_EXTRA_FIELDS` /
   `FG_GRADE_HIDDEN_CARDS` in `Code.gs`, mirroring `src/data/uplData.js` and
   `src/data/qualityData.js`), so once the updated `Code.gs` is in place and the
   tabs are rebuilt, each grade tab shows its current field set.

The Supabase column `qc_activity_draft.batch_start_time` (migration 052) is
**left in place on purpose** — it is simply no longer written or read. Dropping a
column is destructive and unnecessary; keeping it harms nothing.

---

## Why a rebuild is required (and why it is safe)
Removing the two time columns **deletes two columns from the Finished Goods
identity block**, so every column to their right shifts **left by two**. The
layout helpers (`ensureHeader_`) only fill blank trailing header cells — they
**never shift existing data** — so writing the new (shorter) header straight onto
an existing tab would leave the old rows sitting under the wrong, shifted
headers. The adding of new per-grade fields changes the layout the same way.

The safe fix is the project's standard **archive + fresh + replay**:
- **Archive** the current tab (rename to `… (archived <ts>)`), never delete.
- **Create** a fresh tab with the new, correct header.
- **Replay** every saved record from the durable source back into the fresh tab.

Because Finished Goods now uses **per-grade tabs** (`FG - Normal`, `FG - Colour`,
`FG - ADAMA`, … ) **plus** the fallback `Finished Goods` tab, and the column
layout changed for **all** of them, every FG tab must be rebuilt — not just the
fallback.

---

## ⚠️ Will the rebuilt / new tabs retrieve my previous data? (read this)
**Yes — your existing data is replayed back, nothing is lost. With two honest
caveats:**

- **Everything that was actually recorded repopulates exactly** — every value,
  every per-field timestamp, Wet/Dry Sieve and Moisture readings, results, and
  edit history come back in the fresh tabs, routed to the correct grade tab by
  the record's saved grade.
- **The two removed columns (Batch Start Time / Batch End Time) are gone** from
  the new tabs. The values that were under them are not re-displayed (the
  columns no longer exist). The original data still sits in the **archived** tab
  if you ever need to look it up.
- **Brand-new per-grade fields show BLANK on older rows.** A record saved
  *before* a given field existed never captured that field, so its cell in the
  rebuilt tab is blank. Nothing is fabricated. **New records** saved going
  forward populate the full current field set.

This matches the replay mechanism in `Code.gs`: the rebuild re-serves each FG
record through the normal writer (`buildQcLayout_` + per-grade routing), so a row
only shows a cell for a field the record actually carried.

---

## STEP 0 — Prerequisite: no SQL migration is required
Removing the two time fields and the Sample Time needs **no** database change
(the FG save just stops sending `time` / `end_time`; Production → Activity just
stops sending / reading `batch_start_time`). Do **not** drop any column. Skip
straight to Step 1.

> Optional, non-destructive cleanup (only if you want the dead column gone later):
> `qc_activity_draft.batch_start_time` can be dropped with
> `alter table qc_activity_draft drop column if exists batch_start_time;`
> This is **not** needed for anything to work and is safe to skip indefinitely.

## STEP 1 — Replace the QC/Dryer Apps Script
Paste the whole updated `supabase/google_sheets/apps-script/Code.gs` over your
existing Apps Script project (or `clasp push`). It preserves all Script
Properties, the single `syncTick` trigger, RM / IP / FG / **Dryer** routing,
dedup, retry, and formatting. `appsscript.json` is unchanged. Do **not** redeploy
the Edge Functions.

> This is the SAME Apps Script that also handles **Dryer** — only the QC Finished
> Goods identity (the two removed time columns) changed. The Dryer code paths,
> the Dryer spreadsheet, and the RM / In-Process paths are byte-for-byte
> untouched.

## STEP 2 — Rebuild the fallback "Finished Goods" tab (one time, data-safe)
1. Apps Script editor → run **`rebuildFinishedGoodsTab()`**.
   (Archives the old `Finished Goods` tab, creates a fresh one with the new
   header, turns on one-time replay.)
2. Supabase SQL Editor → run:
   ```sql
   select sheets_sync_requeue_qc_fg();
   ```
   Within ~1 minute every FG record re-populates — each routed to its grade tab,
   with blank/unknown grades landing on the fallback `Finished Goods` tab.

## STEP 3 — Rebuild every per-grade FG tab (one time, data-safe)
`rebuildFinishedGoodsTab()` rebuilds only the fallback tab. The per-grade tabs
each need the same archive + fresh treatment because they all lost the two time
columns (and reflect the current per-grade fields). Do this **before** the replay
in Step 2 finishes re-serving, or simply re-run the requeue afterward (replay is
overwrite-by-key, so re-running is safe and never duplicates).

For **each** `FG - <grade>` tab that exists in the Quality Control spreadsheet
(`FG - Normal`, `FG - Colour`, `FG - ADAMA`, and any other `FG - …` tabs):
1. In the Quality Control spreadsheet, **rename** the tab to
   `FG - <grade> (archived <today's date>)` — right-click the tab → Rename.
   (This archives it; it is NOT deleted.)
2. Apps Script editor → run **`initQcTabs`**. This recreates every missing
   `FG - <grade>` tab **with its new, correct header** (idempotent — it never
   clears or duplicates an existing tab).
3. Make sure replay is still ON (Step 2 set `REPLAY_FORCE_WRITE=1`). If you did
   Step 3 in a later session, set it again from the Apps Script editor:
   run `rebuildFinishedGoodsTab()` once more, **or** set the Script Property
   `REPLAY_FORCE_WRITE` = `1` directly (Project Settings → Script Properties).
4. Supabase SQL Editor → run the requeue again so every record re-serves into the
   freshly created grade tabs:
   ```sql
   select sheets_sync_requeue_qc_fg();
   ```
   Within ~1 minute every grade tab repopulates from the durable records.

## STEP 4 — Turn replay off and remove the archives (you do this manually)
1. **Verify first** (see checklist below). Only continue once the new tabs look
   correct.
2. Apps Script editor → run **`clearReplayFlag()`** to restore strict dedup.
3. **Delete the archived tabs manually.** The rebuild **keeps** every archived
   tab (`Finished Goods (archived …)` and each `FG - <grade> (archived …)`) on
   purpose, as your safety backup — the scripts never delete them. Once you have
   confirmed the fresh tabs are correct, **right-click → Delete** each archived
   tab yourself. (Yes — deleting the archived tabs is a manual step, and should
   be done only after verification.)

## STEP 5 — Deploy the website
Rebuild / redeploy the frontend (or it is already live under `npm run dev`). The
website now: omits Batch Start Time / Batch End Time from the FG form and save,
and no longer sends or shows the Production → Activity "Sample Time".

---

## Verify
- **FG form:** Quality Control → Finished Goods no longer shows **Batch Start
  Time** or **Batch End Time**. Saving works with only Manufactured Date, Batch
  No., Grade (defaults to Normal), Dryer, and Product required.
- **Production → Activity:** the live QC card no longer shows a **Sample Time**
  row (Batch No., Dryer, Product, Moisture, Suspensibility, etc. still show).
- **Sheet headers:** no `Finished Goods` / `FG - …` tab has a **Batch Start
  Time** or **Batch End Time** column. Identity columns are now: Manufactured
  Date, Tested By, Batch No., Product, Grade, Dryer.
- **Old data present:** every historical FG record is back in the correct grade
  tab with its values, results, timestamps, and readings — only the two time
  columns are gone, and brand-new per-grade fields are blank on old rows.
- **New grade fields:** record a fresh batch for a grade that gained fields →
  those fields appear populated in that grade's tab.
- **Dryer untouched:** the Dryer spreadsheet and its tabs are exactly as before
  (no rebuild was run against them). Confirm the dryer helper tests still pass:
  `node src/components/dryerHistory.test.mjs`.
- **Archives:** the archived tabs still hold the originals until you delete them
  in Step 4.

## Rollback (if ever needed)
Nothing is destroyed, so rollback is: delete the fresh FG tabs and rename each
`… (archived …)` tab back to its original name. The source records in Supabase
are untouched throughout, and re-pasting the previous `Code.gs` restores the old
layout.
