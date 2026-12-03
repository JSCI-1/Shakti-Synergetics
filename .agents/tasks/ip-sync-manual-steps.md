# In-Process → Google Sheets — Manual Steps (what YOU must do)

This change brings the **In-Process** Quality Control tab up to the same standard
as the completed **Raw Material** tab: every field (each formula input AND each
calculated result) gets its own value column immediately followed by its own
`Timestamp` column (the field's **original website entry time**, IST, `hh:mm:ss
AM/PM`), the selected In-Process test is recorded, headers/data auto-fit, and a
trailing `Final Submission` column holds the submit moment.

**Scope:** In-Process only. Raw Material, Finished Goods, and Dryer are untouched.

---

## 1. Files modified

| File | What changed |
|---|---|
| `supabase/google_sheets/apps-script/Code.gs` | `QC_FIELDS_IP` expanded to include every formula INPUT column (W, w / N, BR, W / sulphurContent, sampleWeight, N, BR / M, m) before each calculated result; `QC_TS_HEADER_MODE.qc_ip` switched `suffix → fixed` (literal `Timestamp` headers, no `(Updated)`); `material` ("In-Process Test") added to `QC_IDENTITY.qc_ip`; added `IP_MATERIAL_LABELS`; made the `material` label render per-section; **Mill-wise Suspensibility is now expanded into real per-mill columns (V1…V10 × BR / Suspension % / Flow Rate / Pass, each mill row followed by one `Timestamp`) instead of a single JSON column** (`IP_MILL_NAMES` / `IP_MILL_COLS`, `fillIpMillCells_`, mill-block in `buildQcLayout_`, and handling in both QC writers); added a new one-time `rebuildInProcessTab()` helper; refreshed stale header comments. |
| `supabase/migrations/026_sheets_sync_requeue_qc_ip.sql` | **New.** Re-defines the shared QC trigger with the expanded In-Process allow-list (so each IP input emits its own `field_change` with its own `field_entry_ts`); adds `sheets_sync_requeue_qc_ip()` to replay existing IP rows. FG/RM allow-lists and the whole `__ts` timestamp mechanism are copied verbatim from 025 — unchanged. `ip_mill_rows` stays in the allow-list (still one DB key; it is only EXPANDED into columns on the sheet side). |
| `supabase/google_sheets/apps-script/Code.gs` (Brand/Type) | Removed the `Brand/Type` column from `QC_IDENTITY.qc_ip` — the In-Process tab no longer has it. RM and FG keep their Brand/Type column (unchanged). The website still stores `values.brand` for IP; it simply isn't written to a sheet column anymore. |
| `supabase/google_sheets/apps-script/Code.gs` (In-Process Test) | Removed the `In-Process Test` (`material`) column from `QC_IDENTITY.qc_ip` — it is not on the website form, so it no longer appears in the sheet. |
| `supabase/google_sheets/apps-script/Code.gs` (per-mill Timestamp) | `fillIpMillCells_` now stamps each mill's Timestamp from that mill row's OWN entry time (`r.__ts`), and only stamps mills that actually have data — so filling only V1 no longer copies V1's time onto V2…V10. |
| `src/components/QualityCheck/QualityCheck.jsx` (per-mill entry time) | `setIpMillCell` / `copySuspToMill` capture a per-mill first-entry timestamp (`__ts`) the first time a mill row gets a value, and `buildRmIpRow` sends it with each mill row. Each mill carries its own original entry time. IP-only; RM/FG/Dryer untouched. |
| `src/components/QualityCheck/QualityCheck.jsx` (stable per-field timestamps) | **The core timestamp-persistence fix.** The IP draft now persists `tsMap` (authoritative entry/change time per field) and `savedValues` (last-saved normalized value per field). On each Print/Download, `computeIpTimestamps` compares every field's normalized current value to its last-saved value: unchanged fields **keep** their original time, new/changed fields get `now`. Numeric values are normalized so `5` and `5.0` are equal. The full `tsMap` is sent as `values.__ts`; the maps are persisted after a successful save. Reset clears them (new entries start a fresh cycle). |
| `supabase/google_sheets/apps-script/Code.gs` (snapshot owns IP timestamps) | `writeQcSnapshot_` now renders each In-Process field's `Timestamp` directly from `values.__ts[<key>]` (authoritative app time), and `writeQcFieldTimestamp_` no longer writes IP non-mill timestamps. This makes repeated Print/Download and repeated sync deterministic — a stable field's timestamp never regenerates, and nothing uses the upload/exec time. |
| `src/components/QualityCheck/QualityCheck.jsx` | **IP-only, additive:** in `buildRmIpRow` the `ip_mill_rows` save now enriches each mill row with its computed `susp` (Suspension %) — the same value the website table shows via `computeRowSusp` — so the sheet's per-mill Suspension column matches the site. Inside the `tab:'ip'` branch only; RM/FG/Dryer paths untouched. |
| `supabase/google_sheets/README.md` | Doc only: In-Process is now live; migrations run `001…026`. |

**Mill-wise Suspensibility fix:** previously the sheet had a single
`Mill-wise Suspensibility (rows)` JSON column. It now mirrors the website's
table: 10 mills (V1…V10), each with `BR (ml)`, `Suspension (%)`,
`Flow Rate (L/hr)`, `Pass`, and one `Timestamp` per mill row (the mill table is
submitted as a block, so a single original-entry time applies per mill row). No
extra SQL is needed for this — `ip_mill_rows` is still one database key; only
the Apps Script layout changed to expand it into columns.

---

## 1a. Do I need to deploy, or does localhost work?

**Localhost is enough to generate and sync data** — no frontend deploy required.
The data path is:

1. **Website save (localhost OK):** running `npm run dev` on `localhost` and
   clicking Print/Download on In-Process inserts into Supabase
   `quality_control_records`, as long as your local `.env` points at the REAL
   Supabase project (`VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`). That insert
   fires the DB trigger and enqueues the sync events. Nothing is "deployed" for
   capture to work.
2. **DB trigger (needs migration 026 applied once):** the new per-input events
   only appear after you run `026_...sql` in the Supabase SQL Editor — a one-time
   SQL paste, not a code deploy.
3. **Sheet write (already running server-side):** the Edge Functions + Apps
   Script run on their existing 1-minute trigger. You only replace `Code.gs`.
   The Edge Functions are **not** redeployed.

So for localhost testing: point `.env` at the real Supabase project, apply
migration 026, paste the new `Code.gs`, then submit from `localhost`. If instead
your local `.env` points at a different/empty project, data lands there and the
Apps Script (configured for the real sheet) won't see it.

## 2. Must I replace `Code.gs`?

**Yes — replace the whole `Code.gs`** in your Apps Script project with the new
version (paste it, or `clasp push`). It preserves everything else: all existing
Script Properties, the single time-driven `syncTick` trigger, the Dryer/RM/FG
routing, dedup (`_SyncState`), retry, and formatting. No new project, no new or
duplicated trigger. `appsscript.json` is unchanged — leave it as is.

---

## 3. Is a Supabase SQL migration required?

**Yes — run `026_sheets_sync_requeue_qc_ip.sql` once**, in the Supabase SQL
Editor, **after** 021/022 (and it is fine that 024/025 already ran). It:

1. Re-defines `tg_sheets_sync_quality_control_records()` with the expanded
   In-Process allow-list (and re-attaches the trigger). This is a
   `create or replace` — safe and idempotent.
2. Creates `sheets_sync_requeue_qc_ip()` (used in step 4).

The complete SQL is the file `supabase/migrations/026_sheets_sync_requeue_qc_ip.sql`.
Paste its entire contents into a new SQL Editor query and Run. Verify:

```sql
-- trigger still present (1 row), function compiled:
select tgname from pg_trigger where tgname = 'trg_sheets_sync_quality_control_records';
select proname from pg_proc  where proname = 'sheets_sync_requeue_qc_ip';
```

No change to `quality_control_records` table schema, no RLS change, no view
change required. (`qc_in_process` / `qc_in_process_mills` / `qc_all` already
expose the In-Process identity, calculated results, and mill rows.)

---

## 3a. Timestamp-stability fix — is any SQL / DB change needed?

**No.** The fix that keeps unchanged fixed-test timestamps stable across repeated
Print/Download is entirely in the frontend (`QualityCheck.jsx`) + Apps Script
(`Code.gs`). The data model is unchanged: the per-field times still travel in
`values.__ts`. No new migration, no column, no trigger change for this fix.
(Migration 026 from the earlier In-Process work is still required for the
per-input columns to exist — but nothing new is added here.)

Acceptance scenarios and how the fix satisfies them:

- **Test A** (enter Solid + Sulphur, save): both newly non-empty → each stamped
  with the save time.
- **Test B** (switch to Suspensibility, save; fixed unchanged): fixed values
  match their saved values → their timestamps are preserved; Suspensibility gets
  its own new time.
- **Test C** (switch to Wet Sieve, save): fixed timestamps still preserved; Wet
  Sieve gets its own time.
- **Test D** (change only Solid Content): only its field(s) get a new time;
  Sulphur and others keep theirs. `5` vs `5.0` is treated as unchanged.
- **Test E** (Reset → enter → save): Reset clears `tsMap`/`savedValues`; new
  values get fresh times.
- **Test F** (delayed sync): the sheet renders `values.__ts` (app time), never
  the Print/Download, Apps Script, or upload time. Repeated sync re-writes the
  same time (idempotent).

## 4. Backfill / replay for existing In-Process rows

Existing In-Process records in the sheet need to be re-written into the rebuilt
tab with the new column layout. Do this ONCE, in order:

1. **Apps Script editor →** run `rebuildInProcessTab()`.
   - Renames the current `In-Process` tab to `In-Process (archived <timestamp>)`
     — **nothing is deleted**; every existing record is preserved there.
   - Creates a fresh `In-Process` tab with the correct headers + formatting.
   - Turns on one-time replay mode.
2. **Supabase SQL Editor →** run:
   ```sql
   select sheets_sync_requeue_qc_ip();
   ```
   (returns the number of In-Process events re-queued). Within ~1 minute
   `syncTick` re-writes them into the clean tab.
3. **Apps Script editor →** once the new tab looks correct, run
   `clearReplayFlag()` to restore strict dedup, then delete the archived tab
   manually.

**Honest note on old records:** re-queuing re-serves the `field_change` /
`current_snapshot` events that already exist in the outbox. Records saved
**before** migration 026 never produced per-INPUT `field_change` events, so for
those old rows the per-input VALUE and per-input `Timestamp` columns stay blank
(the calculated-result columns + their original timestamps still populate). We
do **not** fabricate input values or input timestamps for historical rows. Every
**new** In-Process submission after this deploy carries full per-input values and
per-input original-entry timestamps.

---

## 5. How the existing In-Process sheet is updated safely

`rebuildInProcessTab()` **renames** (never deletes) the old tab to
`In-Process (archived …)`, so all prior records remain intact and recoverable.
The fresh tab is re-populated from the durable outbox via the requeue. You only
delete the archive after you have verified the new tab — nothing is lost at any
point, and you can re-run the requeue safely (upsert-by-`source_pk` overwrites,
never duplicates).

---

## 6. Deployment / authorization / trigger changes

- **Edge Functions:** no change. `sheets-sync-pull` / `sheets-sync-ack` are
  untouched — do **not** redeploy them.
- **Apps Script authorization:** no new scopes (`appsscript.json` unchanged), so
  no re-authorization is normally needed. If Google prompts on first run of
  `rebuildInProcessTab()`, approve the same existing scopes.
- **Trigger:** keep the existing `syncTick` trigger. Do **not** run
  `installTrigger` again (it would just re-create the same single trigger).
- **Script Properties / secrets / spreadsheet IDs:** all preserved — change
  nothing.

---

## 7. How to verify (run real In-Process submissions from the website)

Final acceptance depends on these live checks — I cannot run real website
submissions or the live Google Sheet from here.

1. **Fields/labels match:** open the website **Quality Control → In-Process**,
   enter Solid Content (W, w), Sulphur Content (N, BR, W), select an Additional
   Test (Suspensibility or Wet Sieve) and fill it, fill a few mill rows, set
   Date / Batch No. / Tested By / Time, then **Print / Download**. Confirm the
   `In-Process` sheet row shows the same labels/order: identity columns, then
   each input, then its result, each value followed by a `Timestamp` column.
1a. **Mill table matches the website:** confirm the mill section now shows real
   columns — `Mill V1 – BR (ml)`, `Mill V1 – Suspension (%)`, `Mill V1 – Flow
   Rate (L/hr)`, `Mill V1 – Pass`, `Timestamp`, then the same four + Timestamp
   for V2 … V10 — NOT a single JSON blob column. The BR / Flow Rate / Pass you
   typed and the computed Suspension % match the website's mill table row-for-row.
1b. **Per-mill Timestamp isolation:** fill ONLY mill V1 and submit. In the sheet,
   V1's `Timestamp` shows its entry time and V2…V10's `Timestamp` cells are
   BLANK (no copying). Fill V2 a minute later and confirm V2 gets its own,
   different time while V1's stays unchanged.
1c. **No "In-Process Test" / "Brand/Type" columns:** the In-Process tab has
   neither column (they are not on the website form).
2. **Inputs vs results stored separately:** the input columns (e.g. `Solid
   Content – W`, `Sulphur Content – N`) hold your raw entries; the result columns
   (`Solid Content (%)`, `Sulphur Content (%)`, …) hold the calculated values.
3. **In-Process Test:** the `In-Process Test` column shows the selected test's
   website label (e.g. `Suspensibility`), not an id.
4. **Per-field timestamps at different times:** enter one field, wait a minute,
   enter another, then submit. Each `Timestamp` cell shows the real time that
   field was first typed (IST, `hh:mm:ss AM/PM`), not one shared time.
5. **Delay the sync:** the timestamps reflect the website entry times, not the
   sheet upload time (sync can lag up to ~1 min and the times must not shift).
6. **Edit preserves original entry time:** re-save with one field changed and
   confirm that field's original `Timestamp` is unchanged (edits keep the
   original entry time; an updated value never overwrites the entry timestamp).
7. **Headers exactly `Timestamp`:** every per-field timestamp header reads
   literally `Timestamp` (no `(Updated)`, no field-specific name).
8. **`Final Submission`:** the trailing `Final Submission` column shows the
   submit moment (`dd/MM/yyyy hh:mm:ss AM/PM`, IST); there is no redundant
   trailing bare `Timestamp` column.
9. **Visibility:** all headers and values are fully visible (auto column widths +
   wrapping + row heights); nothing truncated or abbreviated.
10. **No duplicates on re-sync:** run `sheets_sync_requeue_qc_ip();` again — the
    same rows overwrite in place; no duplicate rows or header rows appear.
11. **RM + Dryer unaffected:** confirm the Raw Material and Dryer tabs are
    unchanged (same headers, same data) after all of the above.
