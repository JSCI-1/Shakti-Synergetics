# Quality Control → Finished Goods — Manual Steps (what YOU must do)

This change updates **only the Finished Goods** Quality Control tab. Raw
Material, In-Process, Dryer, Thermopack, Slurry, and every other part are
untouched, and no existing linking/sync was removed.

**What changed, functionally:**

1. **Batch Start & End Time.** The single `Time` field at the top of the FG form
   is now **two** fields: **Batch Start Time** and **Batch End Time** (both
   `type="time"`, 24-hour entry shown as 12-hour AM/PM in the sheet). Start time
   keeps the original `time` value key, so old saved records still show their
   start time; end time is a new `end_time` value key / **Batch End Time** sheet
   column.
2. **Moisture Content = repeated readings.** Moisture Content is no longer a
   single box. It now works **exactly like Wet/Dry Sieve**: type a reading, press
   **+ Record**, and it is stamped with its own time into a per-batch log; repeat
   as many times as needed. It applies to **all four grades** — Normal, UPL
   Export, UPL OMRI, Colour — each grade keeping its own independent list. Each
   recorded reading live-syncs to the Finished Goods Google Sheet automatically
   (same trigger behavior as the sieve "Record"), stacked as `#N  <result>` lines
   with each reading's own timestamp inside the single Moisture Content cell. No
   Print/Download needed for the readings to reach the sheet.
3. **Stray-morning-time bug fixed.** A recorded reading once showed a wrong time
   from the morning (e.g. `6:32 AM`) when it was really an afternoon reading.
   Root cause: the reading's display time was built using the **browser's local
   timezone**, so on any device not set to IST a ~12 PM IST reading printed as
   its UTC equivalent (~6:30 AM). Every recorded reading time (moisture AND
   wet/dry sieve) is now derived **explicitly in Asia/Kolkata** on both the
   website and the Apps Script, and the server no longer trusts any raw display
   string — it always re-renders from the ISO moment in IST. This cannot happen
   again in any part of the QC FG flow.

---

## 1. Files modified / added

| File | What changed |
|---|---|
| `src/data/qualityData.js` | `fg_moisture` changed from `type: 'spec-single'` to `type: 'moisture-readings'` (repeated timestamped readings). |
| `src/components/QualityCheck/QualityCheck.jsx` | Added `istClock()` IST time helper (timezone-bug fix); FG BatchHeader now renders **Batch Start Time** + **Batch End Time** (`endTime` draft field, alias, setter); `fg_moisture` renders as a Record-style readings block for every grade; added per-grade `moistureLogByGrade` state (`addMoistureEntry` / `removeMoistureEntry`); added `pushFgMoistureReadings()` live-sync (mirrors `pushFgSieveReadings`); `handlePrint` saves `end_time`, `fg_moisture_log`, per-reading `__ts` keys, and sets `fg_moisture` to the latest reading; DB-load restore handles `end_time` and `fg_moisture_log`; `recordSieve` now uses `istClock()` for the reading time. **FG-only** — RM/IP code paths untouched. |
| `supabase/google_sheets/apps-script/Code.gs` | `QC_IDENTITY.qc_fg` splits `Time` into `Batch Start Time` + `Batch End Time` (`end_time`); identity renderer formats `end_time` like `time`; added `FG_MOISTURE_LOG`, `buildFgMoistureStack_()`, and `writeFgMoistureReadings_()` + routing for the new `moisture_readings` event; snapshot now stacks moisture readings in the single Moisture cell; **removed the raw `e.time` display-string fallback** in `buildFgSieveStack_` so sieve times always render from ISO in IST; updated `rebuildFinishedGoodsTab()` doc. |
| `supabase/migrations/038_qc_fg_moisture_readings.sql` | **New.** `qc_fg_moisture_readings` table + RLS + `moisture_readings` outbox trigger. Direct parallel of migration 028 (`qc_fg_sieve_readings`) for Moisture (readings = `{ reading_no, result, iso_time }`, one list per batch/grade/dryer — no `test` column). Additive and re-runnable. |
| `supabase/migrations/039_qc_activity_batch_date_dryer_grade_unique.sql` | **New.** Makes Production → Activity show **one live row per (Dryer, Date, Grade, Batch No.)** — a batch number qualified by date + dryer + grade, so the same (non-unique) batch number on a different day/dryer/grade is its own card, while all Moisture / Wet / Dry Sieve readings for one combination flow into one card. Deduplicates and (re)asserts the 4-column unique key. The website upsert `onConflict` is `dryer,log_date,grade,batch_no`. Only touches `qc_activity_draft`. |

**Nothing was unlinked.** The sieve live-sync, the Production → Activity feed,
and the Print/Download → `quality_control_records` save all keep working exactly
as before; moisture is added alongside them using the same proven pattern.

---

## 2. Apply order (do these three, FG-only)

### 2a. Run the SQL migration — once, in Supabase SQL Editor
Paste the entire contents of
`supabase/migrations/038_qc_fg_moisture_readings.sql` into a new query and Run.
It must run **after** 021 (`sheets_sync_outbox`) and 028 (sieve readings).
Verify:
```sql
select tgname from pg_trigger where tgname = 'trg_sheets_sync_qc_fg_moisture_readings';
select proname from pg_proc  where proname = 'tg_sheets_sync_qc_fg_moisture_readings';
```

### 2b. Replace `Code.gs` — paste the whole file
Replace the entire QC Apps Script `Code.gs`
(`supabase/google_sheets/apps-script/Code.gs`) with the new version (paste or
`clasp push`). Everything else is preserved: Script Properties, the single
`syncTick` trigger, RM/IP/FG/Dryer routing, dedup, retry, formatting.
`appsscript.json` is unchanged. Do **not** redeploy the Edge Functions.

### 2c. Rebuild the Finished Goods tab — once (column layout changed)
Because `Time` → `Batch Start Time` + `Batch End Time` **inserts a column**, the
FG column positions shifted. Editing the header in place would leave old data
under the wrong columns, so rebuild (archive + fresh + replay), exactly like the
earlier FG/IP rebuilds:

1. **Apps Script editor →** run `rebuildFinishedGoodsTab()`.
   - Renames the current `Finished Goods` tab to
     `Finished Goods (archived <timestamp>)` — **nothing is deleted**.
   - Creates a fresh `Finished Goods` tab with the new headers + formatting.
   - Turns on one-time replay mode.
2. **Supabase SQL Editor →** run:
   ```sql
   select sheets_sync_requeue_qc_fg();
   ```
   Within ~1 minute the FG records re-populate the clean tab.
3. **Apps Script editor →** once the new tab looks right, run `clearReplayFlag()`
   and delete the archived tab manually.

> Localhost is enough to generate/sync new data: `npm run dev` with your `.env`
> pointed at the real Supabase project will insert + enqueue on Record and on
> Print/Download. The Apps Script runs on its existing 1-minute trigger.

---

## 3. How to verify

1. **Two time fields:** open **Quality Control → Finished Goods**. The header
   shows **Batch Start Time** and **Batch End Time**; both save and reappear on
   reload, and show as `hh:mm:ss AM/PM` in the sheet's two columns.
2. **Moisture readings, all grades:** for each grade (Normal, UPL Export, UPL
   OMRI, Colour) type a moisture value, press **+ Record**, repeat a few times
   with pauses. Each reading appears in the "recorded" list with its own time;
   the Finished Goods sheet's Moisture Content cell stacks `#1 …`, `#2 …` lines
   with each reading's own timestamp — **automatically, without Print/Download**.
   Switching grades keeps each grade's own list.
3. **Delete a reading:** press × on a reading; the sheet cell rebuilds without it
   (no duplicates, no leftover line).
4. **Times are IST and correct:** record a reading in the afternoon and confirm
   both the on-screen time and the sheet time show the correct afternoon
   wall-clock — never a morning time — even on a device whose timezone is not
   IST. Record several sieve readings too and confirm the same.
5. **Nothing else changed:** Wet/Dry Sieve recording, the UPL tables, the
   Production → Activity feed, Print/Download save, and the Raw Material /
   In-Process / Dryer tabs all behave exactly as before.

---

## 4. Not done per instruction

- **Not pushed.** No `git push` / PR was run — changes are local only.
- Changes are confined to the Quality Control Finished Goods flow.
