# QC Finished Goods — Grade-Specific Google Sheets Tabs: Approved Spec

**Status:** AUTHORITATIVE SPEC for the isolated test implementation. No production
change, no deploy, no commit/push, no SQL run, no backfill/replay/requeue. All work stays
as local uncommitted changes in the workspace. This file is the source of truth later
steps and reviewers read; the original user request in the workflow remains authoritative
over any paraphrase here.

Repo root: `c:\Users\tokek\Nashik JSCI\shakti-synergetics`.

---

## 1. Objective

In the Shakti Synergetics app, the QC Finished Goods (FG) section has many grades with
different parameters. The single Google Sheets `Finished Goods` tab is too wide to
navigate. Add **grade-specific tabs inside the existing Quality Control spreadsheet** so
each grade's records and parameters are easier to view, while preserving the existing
Supabase integration, Apps Script sync, timestamps, edit history, deduplication, and the
Dryer Operator workflow. **Work only in an isolated test copy.**

## 2. Confirmed / locked decisions (apply exactly)

1. **ADAMA spelling + routing.** Display name **ADAMA**; destination tab **`FG - ADAMA`**;
   routing key stays **`adama`** (the authoritative stored `values.grade` value — verified
   in `QualityCheck.jsx` `<option value="adama">ADAMA INDIA P LTD.`). Do NOT rename stored
   DB values. Never use `ADMA` in any newly introduced label or map. Route ADAMA records to
   `FG - ADAMA`, not to another grade's tab.
2. **Preserve the merged value+timestamp cell.** Keep the single merged value+timestamp
   cell per field (value on line 1, its own IST timestamp on line 2). Do NOT split into
   `Observation`/`Result` columns. Reuse the existing field-writing and timestamp-history
   helpers. Do not change Supabase structure or the website forms for this task.
3. **Blank/unknown grade → original `Finished Goods` tab.** No `FG - Unassigned` tab. Never
   infer grade from product/batch/params. Preserve the record and existing sync behavior;
   **log/report unknown grades** for investigation (never silently drop). Use existing
   row-matching + dedup so no duplicate/overwritten rows.
4. **Retain the Grade column** in every grade-specific tab, populated from the authoritative
   saved grade. Do not hardcode/infer a different grade from the tab identity.
5. **No historical backfill.** Forward-only sync. Do not replay/requeue historical events,
   do not copy old rows, do not run SQL migrations/backfill functions, do not delete or
   overwrite existing records. Provide a written backfill proposal for future approval only.

## 3. Verified ground truth (re-confirmed by reading the files)

- **Shared Apps Script:** `supabase/google_sheets/apps-script/Code.gs` (GAS V8, var-style).
  It handles BOTH Dryer Operator and QC (RM/IP/FG). This is the **only** file that changes
  for forward-only grade routing. No Supabase/SQL/React change is needed.
- **Grade is already part of FG identity.** `QC_BUSINESS_KEY.qc_fg =
  ['date','batch_no','product','grade','dryer']` (verified at Code.gs ~line 2193).
  `fgBizKey_(biz)` joins `[date, batch, product, grade, dryer]` with grade lowercased and
  blank → `'normal'` (verified ~line 2897). The hidden `_fg_key` column +
  `findOrAppendFgRowByKey_` are the single FG row-match.
- **Dedup / idempotency** = deterministic outbox `event_id` + `_SyncState` ledger (stored
  in the Dryer book, loaded by `loadProcessed_`) + per-event ack/retry + `REPLAY_FORCE_WRITE`
  gate. The key structure must NOT change.
- **13 configured grades** = the Grade dropdown values in
  `src/components/QualityCheck/QualityCheck.jsx` (verified): `normal, export, omri, colour,
  sumitomo, hemani_v, lohiya, adama, biostadt, sanaca, villacrop, yellowstone, iffco`.
- **Per-grade params** come from `src/data/uplData.js`: `UPL_GRADES.export` /
  `UPL_GRADES.omri`, and `TABLE_GRADES[grade]` (`rows` + `hiddenCards` + `nameOverrides`)
  for the company grades. **Normal and Colour use only core WDG cards** (not in
  `TABLE_GRADES`) — preserve exactly; apply NO company params.
- **Current signatures:** `buildQcLayout_(kind)` takes only `kind` today;
  `writeQcSnapshot_(ss, tabName, kind, row)` (~line 2583) receives `tabName` from the caller.
  The merged value+timestamp layout: `valueCol[key] === tsCol[key]` (same column).

## 4. Grade → tab map (locked)

| # | Dropdown label | Stored `grade` key | Param source | Destination tab |
|---|---|---|---|---|
| 1 | Normal | `normal` | core WDG only | `FG - Normal` |
| 2 | UPL Export | `export` | `UPL_GRADES.export` | `FG - UPL Export` |
| 3 | UPL OMRI | `omri` | `UPL_GRADES.omri` | `FG - UPL OMRI` |
| 4 | Colour | `colour` | core WDG only | `FG - Colour` |
| 5 | SUMITOMO CHEMICAL INDIA | `sumitomo` | `TABLE_GRADES.sumitomo` | `FG - SUMITOMO` |
| 6 | HEMANI INDUSTRIES UNIT - V | `hemani_v` | `TABLE_GRADES.hemani_v` | `FG - Hemani Unit V` |
| 7 | LOHIYA CHEMICAL LTD. | `lohiya` | `TABLE_GRADES.lohiya` | `FG - Lohiya` |
| 8 | ADAMA INDIA P LTD. | `adama` | `TABLE_GRADES.adama` | `FG - ADAMA` |
| 9 | BIOSTADT INDIA LTD. | `biostadt` | `TABLE_GRADES.biostadt` | `FG - Biostadt` |
| 10 | Sanaca Dubai | `sanaca` | `TABLE_GRADES.sanaca` | `FG - Sanaca Dubai` |
| 11 | Villa Crop | `villacrop` | `TABLE_GRADES.villacrop` | `FG - Villa Crop` |
| 12 | Yellowstone | `yellowstone` | `TABLE_GRADES.yellowstone` | `FG - Yellowstone` |
| 13 | IFFCO | `iffco` | `TABLE_GRADES.iffco` | `FG - IFFCO` |

Blank/unknown grade → original `Finished Goods` tab (fallback + log).

## 5. Code.gs changes (all additive, FG-only)

- **new** `FG_GRADE_TABS` — grade key → tab name map (§4).
- **new** `fgTabForGrade_(grade)` — lowercase/trim/normalize; blank or UNKNOWN → original
  `'Finished Goods'` tab and LOG the unknown grade; honor a `FG_GRADE_ROUTING='off'`
  Script-Property kill-switch that returns `'Finished Goods'`.
- **new** `QC_FIELDS_FG_BY_GRADE` + `fgFieldsForGrade_(grade)` — per-grade field catalogs
  derived from the existing `QC_FIELDS_FG` globals + a `uplData` mirror (core WDG minus the
  grade's hiddenCards, plus the grade's UPL/table rows).
- `buildQcLayout_` — accept an **optional** `grade`; for `qc_fg` use
  `fgFieldsForGrade_(grade)`. With **no grade arg it MUST return today's exact global
  layout** so the original `Finished Goods` tab stays byte-for-byte identical.
- `writeQcSnapshot_` qc_fg branch (~line 2603), `writeFgSieveReadings_`,
  `writeFgMoistureReadings_` — resolve `tabName = fgTabForGrade_(biz.grade)` and build the
  grade layout.
- `initQcTabs` — also ensure each `FG_GRADE_TABS` tab + header exists idempotently.
- Reuse `ensureHeader_`, `formatQcTab_`, `getOrCreateSheet_`, the merged value+timestamp
  cell writers, and all timestamp/sieve/moisture stacking UNCHANGED.

## 6. Usability per tab

Freeze header row + leading identity columns through `Dryer`; enable filter; readable
widths; wrap long labels; IST `hh:mm:ss a` timestamps. Reuse `formatQcTab_`, extend only as
needed.

## 7. Isolation + local test harness

This repo has no live Google credentials and cannot touch any real spreadsheet. "Test"
means: (a) default-safe code (no grade arg → original layout; kill-switch present;
unknown → fallback), and (b) a LOCAL, runnable Node harness exercising the PURE routing +
layout logic without Google APIs. Create
`supabase/google_sheets/apps-script/test/fg-grade-routing.test.mjs` matching the project
test style (`src/components/dryerHistory.test.mjs`): plain assertions, `node`-runnable,
non-zero exit on failure. The harness MUST assert:

- Every one of the 13 grades routes to its exact tab (`adama` → `FG - ADAMA`).
- Blank and unknown grade → `Finished Goods`.
- `FG_GRADE_ROUTING='off'` → `Finished Goods`.
- Normal and Colour catalogs contain ONLY core WDG fields and NONE of the company/UPL
  fields.
- Each company grade's catalog includes its own rows and excludes its hiddenCards.
- The Grade column exists in every grade layout.
- `buildQcLayout_()` with no grade equals the current global FG layout exactly.
- `fgBizKey_` is unchanged and keeps grade/batch/date/product/dryer distinct so repeated
  same-key events map to one row (idempotency) and different grades/batches never collide.

Run the harness with `node` and make it pass. Do NOT attempt any network/Google call.

## 8. Hard constraints

No git commit/push; no production deploy; no SQL run; no requeue/replay/reset/rebuild; do
not modify the three original QC tabs' layout or any Dryer path; do not change React forms
or Supabase schema. Edit the real workspace files directly (no worktree).

## 9. Deliverables the final report must cover (spec §17)

Files + functions changed; final grade → tab map; ADAMA spelling + verified `adama` key;
merged cell format preserved; Grade column retained in every tab; blank/unknown →
`Finished Goods` fallback (with logging); harness results for all 13 grades incl Normal &
Colour; dedup/retry/timestamp/edit-history reasoning + test results; regression reasoning
for Dryer/RM/IP/original-FG (those code paths untouched + `buildQcLayout_` default
unchanged + default-safe); confirmation no backfill ran; confirmation no production
change/deploy/commit/push; a written rollback plan (revert Code.gs version / set
`FG_GRADE_ROUTING=off` / never delete new tabs / resume is duplicate-safe via
`_fg_key` + `_SyncState`); a separate written backfill proposal (not executed); remaining
risks.
