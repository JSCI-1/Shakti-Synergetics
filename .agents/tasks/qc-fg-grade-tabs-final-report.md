# QC Finished Goods Grade-Specific Tabs — Final Report (test-only implementation)

Implementation done directly in this workspace as local, uncommitted changes. No
production action, no deploy, no commit/push, no SQL run, no backfill. All routing/layout
logic verified with a local Node harness that never touches Google.

---

## 1. Files and functions changed

**`supabase/google_sheets/apps-script/Code.gs`** (the shared Dryer + QC Apps Script — the
only source file changed):

New, additive, FG-only constants + helpers (inserted after `QC_FIELD_CATALOG`):
- `FG_GRADE_TABS` — grade key → tab name (13 grades).
- `FG_ORIGINAL_TAB = 'Finished Goods'` — fallback tab constant.
- `FG_CORE_WDG_KEYS` — the core WDG field keys shared by standard grades.
- `FG_GRADE_HIDDEN_CARDS` — per-grade hidden card ids (mirrors `uplData.js` `*_HIDDEN_CARDS` / `hideTests`).
- `FG_GRADE_EXTRA_FIELDS` — per-grade extra parameter rows `[key,label]` (mirrors `UPL_GRADES` + `TABLE_GRADES` row ids/labels).
- `fgNormalizeGrade_(grade)` — trim+lowercase, blank→`normal` (identical rule to `fgBizKey_`).
- `fgTabForGrade_(grade)` — resolve destination tab; honors `FG_GRADE_ROUTING=off` kill-switch; unknown→original tab + logs.
- `fgFieldsForGrade_(grade)` — build the grade catalog (core WDG minus hidden cards + grade rows); returns `null` for unknown → global catalog.

Modified functions (minimal, FG-branch-only):
- `buildQcLayout_(kind, grade)` — new optional `grade` arg; for `qc_fg` with a resolvable grade uses the narrow per-grade catalog, else the full global `QC_FIELDS_FG`. Now also returns `fields` on the layout. **With no grade it returns today's exact global layout.**
- `writeQcSnapshot_` — for `qc_fg`, resolves `tabName = fgTabForGrade_(vals.grade)`, builds the grade layout, iterates `layout.fields`. RM/IP unchanged.
- `writeFgSieveReadings_` — resolves grade tab + grade layout from `biz.grade`; grades that hide a sieve skip it safely.
- `writeFgMoistureReadings_` — same grade-tab resolution; grades that hide Moisture skip safely.
- `initQcTabs` — additionally pre-creates every `FG_GRADE_TABS` tab with its per-grade header (idempotent).
- `formatQcTab_` — for FG tabs (detected by the hidden `_fg_key` column) freezes the leading batch-identification columns through `Dryer` and enables a header filter. RM/IP/Dryer tabs unaffected.

**New test harness (not production code):**
`supabase/google_sheets/apps-script/test/fg-grade-routing.test.mjs` — 80 assertions over the pure routing/layout logic; loads `Code.gs` in a VM with GAS globals stubbed; never calls Google.

Untouched: `syncTick`, pull/ack protocol, `_SyncState` ledger, retry/lock logic, `ensureHeader_`, the three original QC tab catalogs (RM/IP/FG-global), all Dryer functions, `writeQcFieldTimestamp_` (already a no-op for FG), the React app, Supabase schema, and all SQL migrations.

## 2. Final grade → tab mapping

| Grade (display) | Stored key | Tab |
|---|---|---|
| Normal | normal | FG - Normal |
| Colour | colour | FG - Colour |
| UPL OMRI | omri | FG - UPL OMRI |
| UPL Export | export | FG - UPL Export |
| ADAMA | adama | FG - ADAMA |
| Lohiya | lohiya | FG - Lohiya |
| Biostadt | biostadt | FG - Biostadt |
| SUMITOMO | sumitomo | FG - SUMITOMO |
| Hemani Industries Unit - V | hemani_v | FG - Hemani Unit V |
| Sanaca Dubai | sanaca | FG - Sanaca Dubai |
| Villa Crop | villacrop | FG - Villa Crop |
| Yellowstone | yellowstone | FG - Yellowstone |
| IFFCO | iffco | FG - IFFCO |
| blank / unknown | — | Finished Goods (original, fallback) |

## 3. ADAMA spelling + verified key
Display/tab name is **ADAMA** / **`FG - ADAMA`**; the routing key is the authoritative
stored value **`adama`** (verified against the `<option value="adama">` dropdown entry and
`fgBizKey_`). No DB value renamed; the string `FG - ADMA` appears nowhere (harness asserts
this). `ADAMA`/mixed case normalizes to `adama` and routes correctly.

## 4. Merged value+timestamp format preserved
No Observation/Result column split. The grade tabs reuse the existing one-column-per-field
merged value+timestamp cell (`qcMergeCell_`, `qcMergeSieveStack_`, `buildFgSieveStack_`,
`buildFgMoistureStack_`) exactly as the original FG tab. Only the catalog (which fields)
and destination tab change.

## 5. Grade column retained
`QC_IDENTITY.qc_fg` is unchanged, so every grade layout keeps the `Grade` identity column,
populated from the authoritative `values.grade`. Harness asserts `Grade` is in the header
and `grade` in `identityKeys` for all 13 grades.

## 6. Blank/unknown fallback
Blank grade normalizes to `normal` → `FG - Normal` (consistent with `fgBizKey_`). Truly
unknown grades route to the original `Finished Goods` tab and are logged via `Logger.log`;
never guessed from product/batch/params, never dropped.

## 7. Routing results — all configured grades (incl. Normal & Colour)
`node supabase/google_sheets/apps-script/test/fg-grade-routing.test.mjs` → **ALL 80 TESTS
PASSED** (exit 0). Verified: all 13 grades route exactly; Normal & Colour carry only core
WDG and identical catalogs with zero company/UPL params; each company grade includes its
own rows and excludes its hidden cards (incl. hidden-card input keys); kill-switch routes
all grades to the original tab.

## 8. Dedup / retry / timestamp / edit-history
- **Dedup/row-matching unchanged:** FG rows still match by `fgBizKey_` (date|batch|product|grade|dryer) via the hidden `_fg_key` column + `findOrAppendFgRowByKey_`; `_SyncState` ledger + deterministic `event_id` + ack/retry are untouched. Harness confirms `fgBizKey_` is byte-identical, idempotent (same input→same key), and keeps grades/batches/dates distinct.
- **Timestamps/edit history unchanged:** values + per-field entry/update times still come from the snapshot's `values.__ts`; sieve/moisture readings keep their website-recorded IST times and stacked history; `Final Submission` from `created_at`. No upload/sync time ever substitutes an entry time; retries/replays rebuild identical cell content.
- **Partial-update safety unchanged:** the snapshot only writes catalog keys and preserves the existing "don't blank a valid value" behavior.

## 9. Regression — Dryer / Raw Material / In-Process
Those code paths are literally untouched: `routeAndWrite_` still sends RM/IP/FG events with
`TAB.QC[kind]`, and the FG writers override the tab internally only for `qc_fg`;
`buildQcLayout_` without a grade is unchanged for RM/IP (and for the original FG tab);
`writeQcFieldTimestamp_` still returns immediately for FG and is unchanged for RM/IP mills;
all Dryer functions and `SPREADSHEET_ID_DRYER` are never referenced by the new code. The
existing `src/components/dryerHistory.test.mjs` still passes. `Code.gs` evaluates with no
syntax error (loaded into a VM by the harness).

## 10. No backfill
Forward-only. No requeue/replay/reset/rebuild helper was run; no SQL executed. A separate
backfill proposal is provided (`qc-fg-grade-tabs-backfill-proposal.md`) for future approval,
not executed.

## 11. No production changes
No production spreadsheet/Script-Property/trigger change; no Edge Function or Apps Script
deploy; no SQL migration; no git commit or push. All changes are local, uncommitted edits
to `Code.gs` and a new local test file.

## 12. Remaining risks / notes
- **Live validation still pending:** this workspace has no Google credentials, so routing against a real test spreadsheet copy was not run. The pure logic is fully covered, but the in-sheet behaviors (freeze/filter rendering, lazy tab creation, idempotent header growth on a populated sheet) should be confirmed once on an isolated test copy (manual steps below) before any production rollout.
- **Grade-tab parameter labels** for the company grades were mirrored from `uplData.js`. If a grade's spec text changes there, update `FG_GRADE_EXTRA_FIELDS` to match. The *values* always come from Supabase keyed by row id, so a label drift is cosmetic, not a data risk.
- **`FG - Hemani Unit V`** uses row-id prefix `hemani_` (stored key `hemani_v`) — matches the website (`hemani_*` row ids under the `hemani_v` grade).

## Manual test-copy steps (for when you want live validation)
1. File → Make a copy of the production QC spreadsheet → "QC Records (TEST COPY)"; note its id.
2. Create a separate test Apps Script project; set its Script Properties with `SPREADSHEET_ID_QC` = the TEST COPY id (and test `PULL_URL`/`ACK_URL`), leaving production untouched.
3. Paste this `Code.gs`; run `initQcTabs` → 13 grade tabs + 3 original QC tabs appear.
4. Feed synthetic batches per grade (incl. Normal/Colour, a blank grade, an unknown grade); verify tab routing, merged cells, IST timestamps, Pass/Fail, and no cross-grade collision.
5. Re-run the same events/retries → no duplicate rows/tabs/headers.
6. Confirm the copied original FG/RM/IP/Dryer tabs are unchanged.
