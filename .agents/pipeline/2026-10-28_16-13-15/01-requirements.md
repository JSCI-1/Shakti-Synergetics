# Requirements — QC Finished Goods Grade-Specific Google Sheets Tabs (Isolated Test)

## Summary

The QC Finished Goods (FG) section of the Shakti Synergetics app supports 13 grades, each
with a different parameter set. Today every FG record lands in one shared Google Sheets
`Finished Goods` tab that has grown too wide to navigate. This feature adds grade-specific
tabs inside the existing Quality Control spreadsheet so each grade's records and
parameters are isolated and readable, while leaving every other workflow byte-for-byte
unchanged.

The work is **data-safety-critical**: the Apps Script (`Code.gs`) is shared by both the
Dryer Operator and QC modules, so the change must not disturb Dryer, QC Raw Material (RM),
QC In-Process (IP), or the original FG tab. Routing is **forward-only** and purely a read
of the already-authoritative `grade` value that is part of the FG business key today — no
Supabase/SQL/React change and no historical backfill. Because the environment has no live
Google credentials, "test" means default-safe code plus a local Node harness that
exercises the pure routing and layout logic without Google APIs. All changes stay as local
uncommitted edits; nothing is committed, deployed, or run against production.

The five product decisions below are **locked** (pre-approved): they are stated as
requirements, not open choices.

## Assumptions

Each was re-confirmed by reading the referenced source and prior-inspection files, not
re-derived.

- **A1.** The only file that changes for routing is
  `supabase/google_sheets/apps-script/Code.gs`. No Supabase migration, Edge Function, or
  React change is in scope. (Confirmed: grade is already in the FG key; routing is a read.)
- **A2.** The authoritative grade list is exactly the 13 Grade dropdown `<option value>`
  keys in `QualityCheck.jsx` — `normal, export, omri, colour, sumitomo, hemani_v, lohiya,
  adama, biostadt, sanaca, villacrop, yellowstone, iffco`. There is no 14th configured
  grade. (Confirmed by reading the dropdown.)
- **A3.** The stored grade key for ADAMA is `adama` (dropdown option value; label is
  "ADAMA INDIA P LTD."). The destination tab is `FG - ADAMA`. The legacy `ADMA` spelling
  in the older design draft and in `uplData.js` comments/variable names (e.g.
  `ADMA_EXTRA_PARAMS`) is a pre-existing internal artifact and must NOT propagate into any
  new label, tab name, or map. (Confirmed.)
- **A4.** `QC_BUSINESS_KEY.qc_fg = ['date','batch_no','product','grade','dryer']` and
  `fgBizKey_` lowercases grade and coerces blank → `'normal'`. The hidden `_fg_key` column
  and `findOrAppendFgRowByKey_` are the single FG row-match; dedup is the outbox `event_id`
  + `_SyncState` ledger (in the Dryer book) + per-event ack/retry + `REPLAY_FORCE_WRITE`.
  None of this changes. (Confirmed at Code.gs ~lines 2193, 2897, 2603.)
- **A5.** Normal and Colour have no `TABLE_GRADES` entry and use only the core WDG cards;
  their catalogs must equal the core WDG field set with no company/UPL fields. (Confirmed:
  no `colour`/`normal` entry in `TABLE_GRADES`.)
- **A6.** `buildQcLayout_` currently takes only `kind`; adding an optional trailing `grade`
  parameter is backward-compatible, and an absent `grade` must reproduce today's exact
  global FG layout. `writeQcSnapshot_(ss, tabName, kind, row)` already receives `tabName`
  from its caller, so the caller (snapshot writer, sieve writer, moisture writer) is where
  `fgTabForGrade_` is resolved. (Confirmed by reading the signatures.)
- **A7.** Because there are no live credentials, acceptance is proven by (a) default-safe
  code behavior and (b) a pure-logic Node harness. Live-spreadsheet verification (tab
  creation, cell rendering, cross-device sync) is explicitly out of scope for this step and
  deferred to a real test-copy run by the user. (Stated in the request's isolation section.)

## Functional Requirements

**Grade → tab routing**

- FR1. Add a `FG_GRADE_TABS` constant in `Code.gs` mapping each of the 13 grade keys to its
  tab name exactly per the locked map (§ "Grade → tab map" below).
- FR2. Add `fgTabForGrade_(grade)` that normalizes the input (trim, lowercase) and returns
  the mapped tab name; a blank or unrecognized grade returns the original `'Finished Goods'`
  tab and logs the unknown grade value for investigation (never silently discards the
  event).
- FR3. `fgTabForGrade_` must honor a `FG_GRADE_ROUTING` Script Property kill-switch: when
  set to `'off'`, it returns `'Finished Goods'` for all grades.
- FR4. Routing must read the authoritative saved grade only. It must never infer a grade
  from product, batch number, or parameter values.

**Per-grade layout**

- FR5. Add `QC_FIELDS_FG_BY_GRADE` + `fgFieldsForGrade_(grade)` producing a per-grade field
  catalog derived from the existing `QC_FIELDS_FG` globals plus a `uplData` mirror: core WDG
  fields minus the grade's `hiddenCards`, plus the grade's UPL/table rows (and applying the
  grade's `nameOverrides` where present).
- FR6. Normal and Colour catalogs contain only the core WDG fields and none of the
  company/UPL fields; no company-specific parameters are applied to them.
- FR7. Each company grade's catalog includes that grade's own rows and excludes its
  `hiddenCards`.
- FR8. `buildQcLayout_` accepts an optional `grade`; for `qc_fg` with a grade it uses
  `fgFieldsForGrade_(grade)`. **Called with no grade, it must return today's exact global
  FG layout** (header labels and column order identical) so the original `Finished Goods`
  tab is byte-for-byte unchanged.
- FR9. Every grade tab retains the full identity block — Manufactured Date, Tested By,
  Batch No., Batch Start Time, Batch End Time, Product, **Grade**, Dryer — plus the hidden
  `_fg_key`. The Grade column is populated from the authoritative saved grade, not inferred
  from the tab.
- FR10. Preserve the single merged value+timestamp cell per field (value line 1, its own
  IST `hh:mm:ss a` timestamp line 2). Do not split into Observation/Result columns. Keep
  the separate `Final Submission` column and the in-cell stacking for Wet/Dry Sieve and
  Moisture readings unchanged.

**Writers and tab provisioning**

- FR11. In the `qc_fg` branch of `writeQcSnapshot_`, `writeFgSieveReadings_`, and
  `writeFgMoistureReadings_`, resolve `tabName = fgTabForGrade_(biz.grade)` and build the
  grade layout, so a batch's snapshot, sieve readings, and moisture readings all land on the
  same `_fg_key` row in the same grade tab.
- FR12. `initQcTabs` additionally ensures each `FG_GRADE_TABS` tab and its header exist,
  idempotently (reusing `getOrCreateSheet_` + `ensureHeader_`), with no duplicate tabs or
  headers on repeated runs, and without clearing or rebuilding any existing tab.
- FR13. Reuse `ensureHeader_`, `formatQcTab_`, `getOrCreateSheet_`, and the merged
  value+timestamp cell writers unchanged; extend `formatQcTab_` only as needed for the
  per-tab usability requirements (FR14).
- FR14. Each grade tab freezes the header row and the leading identity columns through
  `Dryer`, enables a filter on the header, uses readable column widths, wraps long labels,
  and formats timestamps as IST `hh:mm:ss a`.

**Fallback and preservation**

- FR15. Blank/unknown-grade FG records route to the original `Finished Goods` tab (no
  `FG - Unassigned` tab) and are preserved; the unknown grade is logged.
- FR16. Dryer Operator, QC Raw Material, and QC In-Process events must never be routed
  through the FG grade handler; their tabs, catalogs, and writers are untouched.
- FR17. No historical backfill is performed: no replay/requeue/reset/rebuild helper and no
  SQL is run; old rows are not copied; existing records are not deleted or overwritten. A
  written backfill proposal is produced for future approval only.

**Local test harness**

- FR18. Create `supabase/google_sheets/apps-script/test/fg-grade-routing.test.mjs`, matching
  the `src/components/dryerHistory.test.mjs` style (framework-free assertions, `node`-run,
  non-zero exit on failure), exercising the pure functions (`FG_GRADE_TABS`,
  `fgTabForGrade_`, `fgFieldsForGrade_`, `fgBizKey_`, and `buildQcLayout_` header
  composition) without any Google API. Achieve this by factoring the pure logic so it is
  require-able without `SpreadsheetApp`, or by loading the `Code.gs` text and evaluating only
  its pure portions.
- FR19. The harness must run via `node` and pass, asserting every item in the Acceptance
  Criteria below. It must make no network or Google call.

## Non-Functional Requirements

- NFR1. **Isolation / data safety.** No git commit or push, no production deploy, no SQL
  execution, no requeue/replay/reset/rebuild. All changes remain local uncommitted edits in
  the workspace. Secrets (Script Properties, spreadsheet IDs, Edge Function URLs) are never
  modified.
- NFR2. **Default-safe behavior.** Absence of a grade argument, an unknown/blank grade, and
  the `FG_GRADE_ROUTING=off` kill-switch all resolve to today's original behavior, so a
  mis-deploy cannot corrupt existing data.
- NFR3. **Additive, scoped change.** All new behavior is behind the FG path; no shared
  helper changes behavior for Dryer, RM, IP, or the original FG tab. No field mapping is
  inserted into the middle of `QC_FIELDS_FG`; the global catalog stays as-is for the
  original tab.
- NFR4. **Idempotency / dedup unchanged.** The `_fg_key` + `_SyncState` + `event_id` +
  ack/retry machinery is reused verbatim so repeated delivery or replay rewrites the same
  row/cell and never creates duplicate rows or duplicate readings.
- NFR5. **Reversibility.** A documented rollback exists: revert the `Code.gs` version, or
  set `FG_GRADE_ROUTING=off`; new grade tabs are never deleted; resume is duplicate-safe.

## Acceptance Criteria

Each is specific and testable; items 1–8 are asserted by the Node harness (FR18–FR19).

1. Each of the 13 grade keys routes to its exact tab via `fgTabForGrade_`:
   `normal→FG - Normal`, `export→FG - UPL Export`, `omri→FG - UPL OMRI`,
   `colour→FG - Colour`, `sumitomo→FG - SUMITOMO`, `hemani_v→FG - Hemani Unit V`,
   `lohiya→FG - Lohiya`, **`adama→FG - ADAMA`**, `biostadt→FG - Biostadt`,
   `sanaca→FG - Sanaca Dubai`, `villacrop→FG - Villa Crop`, `yellowstone→FG - Yellowstone`,
   `iffco→FG - IFFCO`.
2. `fgTabForGrade_('')`, whitespace-only, and any unrecognized grade return
   `'Finished Goods'`; the unknown value is logged.
3. With `FG_GRADE_ROUTING='off'`, `fgTabForGrade_` returns `'Finished Goods'` for every
   grade (including valid ones).
4. The `normal` and `colour` catalogs contain exactly the core WDG fields and none of the
   company/UPL field ids (no `upl_*`, no `<grade>_*` table-row ids).
5. For each company grade, its catalog includes its own rows (e.g. `adama_ph`,
   `upl_exp_ps_10`, `upl_omri_ds_500`, `sanaca_arsenic`) and excludes every id in that
   grade's `hiddenCards`.
6. Every grade layout's header includes a `Grade` column.
7. `buildQcLayout_('qc_fg')` with no grade produces a header array identical (same labels,
   same order) to the current global FG layout.
8. `fgBizKey_` output is unchanged for representative inputs: same `(date, batch, product,
   grade, dryer)` yields one identical key (idempotent single-row mapping), and differing
   grade or batch yields distinct keys (no collision); blank grade coerces to `normal`.
9. The harness runs with `node` and exits 0 (all assertions pass) with no network call.
10. No modification is made to any Dryer, RM, IP, or original-FG code path, to React forms,
    or to the Supabase schema (verifiable by diff scope confined to `Code.gs` plus the new
    test file, and the spec file).
11. No git commit/push, no deploy, no SQL run, and no backfill/replay was executed
    (verifiable from command history: only `node` test runs and file edits).
12. The final report contains the spec §9 deliverables, including a written rollback plan
    and a separate, non-executed backfill proposal.

## Grade → tab map (locked reference)

| Grade key | Tab |
|---|---|
| `normal` | `FG - Normal` |
| `export` | `FG - UPL Export` |
| `omri` | `FG - UPL OMRI` |
| `colour` | `FG - Colour` |
| `sumitomo` | `FG - SUMITOMO` |
| `hemani_v` | `FG - Hemani Unit V` |
| `lohiya` | `FG - Lohiya` |
| `adama` | `FG - ADAMA` |
| `biostadt` | `FG - Biostadt` |
| `sanaca` | `FG - Sanaca Dubai` |
| `villacrop` | `FG - Villa Crop` |
| `yellowstone` | `FG - Yellowstone` |
| `iffco` | `FG - IFFCO` |
| blank / unknown | `Finished Goods` (fallback + log) |

## Out of Scope

- Any production change, deploy, commit, push, SQL execution, or Script Property/config
  change.
- Historical backfill, replay, requeue, reset, or rebuild of existing FG rows (a written
  proposal only is in scope).
- Live Google Sheets verification (actual tab creation, cell rendering, cross-device sync)
  and any network/Google API call — deferred to a user-run test copy.
- Changes to the Dryer Operator, QC Raw Material, or QC In-Process data paths, tabs,
  catalogs, or writers.
- Changes to the React forms (`QualityCheck.jsx`) or the Supabase schema, views, triggers,
  or Edge Functions.
- Splitting fields into separate Observation/Result columns, or any change to the merged
  value+timestamp cell format.
- Changing the `_fg_key` business-key structure or the dedup/ack/retry machinery.
