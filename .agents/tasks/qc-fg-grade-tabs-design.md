# QC Finished Goods — Grade-Specific Tabs: Design (for approval)

**Status:** DESIGN ONLY. No production change, no deploy, no SQL run, no commit/push, no
backfill. This document is the deliverable for §16; implementation happens only in an
isolated test copy after approval.

**Scope:** Add additive, grade-specific tabs *inside the existing Quality Control
spreadsheet* so each Finished Goods (FG) grade has its own narrow tab instead of sharing
the one very wide `Finished Goods` tab. Everything else — the original `Finished Goods`
tab, Raw Material, In-Process, all Dryer Operator tabs, Supabase, triggers, Edge
Functions, dedup, timestamps — is preserved unchanged.

All facts below are taken verbatim from the current code, not assumed. Key source files
inspected:
- `supabase/google_sheets/apps-script/Code.gs` (the shared Dryer + QC Apps Script worker)
- `src/data/uplData.js` (grade registry + per-grade parameter tables)
- `src/components/QualityCheck/QualityCheck.jsx` (FG save + grade dropdown)
- `supabase/migrations/022_sheets_sync_triggers.sql` (QC outbox trigger)
- `supabase/migrations/027_sheets_sync_requeue_qc_fg.sql` (FG replay)
- `.agents/tasks/gsheets-inspection-mapping.md`, `gsheets-design.md`, `qc-fg-apply-steps-FINAL.md`

---

## 0. The one decisive finding that makes this safe

`fgBizKey_(biz)` in `Code.gs` already includes **grade** in the FG row identity:

```js
function fgBizKey_(biz) {
  var date    = coalesce_(biz.date).trim();
  var batch   = coalesce_(biz.batch_no).trim();
  var product = coalesce_(biz.product).trim();
  var grade   = coalesce_(biz.grade).trim().toLowerCase();
  if (grade === '') grade = 'normal';
  var dryer   = coalesce_(biz.dryer).trim().toUpperCase();
  return [date, batch, product, grade, dryer].join('|');
}
```

Consequences, all verified:

1. **Grade is already an authoritative, normalized part of the batch identity.** Different
   grades already never collide, even inside the one shared FG tab today (§9 requirement
   is already met at the key level).
2. **Routing to a per-grade tab is a pure read of `grade`** — the same value already in
   `payload.biz.grade` / the snapshot identity. No new identity source is invented.
3. **The `_fg_key` dedup contract is unchanged.** Moving a grade's rows to a grade tab
   keeps the exact same key in that tab's hidden `_fg_key` column, so the Print/Download
   snapshot, the live sieve writer, and the live moisture writer still share one row per
   batch and retries/replays still overwrite identically (no duplicate rows).

So the change is fundamentally: **"pick the destination tab name from `grade` instead of
always `Finished Goods`,"** plus a **grade-specific header catalog** so each tab is narrow.
The row-matching, dedup, timestamp, and ack machinery is reused untouched.

---

## 1. Deliverable 1 — Configured grades → destination tabs

The authoritative grade list is the Grade dropdown in `QualityCheck.jsx` (the value stored
in `values.grade`), cross-checked against `TABLE_GRADES` + the UPL grades in `uplData.js`.
**13 grades**, exactly matching the task (two spelling/key notes flagged):

| # | Grade label (dropdown) | **Stored `grade` key** | Param source | Proposed tab |
|---|---|---|---|---|
| 1 | Normal | `normal` | core WDG cards (no table grade) | `FG - Normal` |
| 2 | UPL Export | `export` | `UPL_GRADES.export` | `FG - UPL Export` |
| 3 | UPL OMRI | `omri` | `UPL_GRADES.omri` | `FG - UPL OMRI` |
| 4 | Colour | `colour` | core WDG cards (no table grade) | `FG - Colour` |
| 5 | SUMITOMO CHEMICAL INDIA | `sumitomo` | `TABLE_GRADES.sumitomo` | `FG - SUMITOMO` |
| 6 | HEMANI INDUSTRIES UNIT - V | `hemani_v` | `TABLE_GRADES.hemani_v` | `FG - Hemani Unit V` |
| 7 | LOHIYA CHEMICAL LTD. | `lohiya` | `TABLE_GRADES.lohiya` | `FG - Lohiya` |
| 8 | ADAMA INDIA P LTD. | **`adama`** | `TABLE_GRADES.adama` | `FG - ADMA` |
| 9 | BIOSTADT INDIA LTD. | `biostadt` | `TABLE_GRADES.biostadt` | `FG - Biostadt` |
| 10 | Sanaca Dubai | `sanaca` | `TABLE_GRADES.sanaca` | `FG - Sanaca Dubai` |
| 11 | Villa Crop | `villacrop` | `TABLE_GRADES.villacrop` | `FG - Villa Crop` |
| 12 | Yellowstone | `yellowstone` | `TABLE_GRADES.yellowstone` | `FG - Yellowstone` |
| 13 | IFFCO | `iffco` | `TABLE_GRADES.iffco` | `FG - IFFCO` |

**Flags for your confirmation:**

- **ADMA key spelling:** the dropdown value is **`adama`** (not `adma`). The tab name
  `FG - ADMA` matches your table; the routing key is `adama`. The grade→tab map must use
  `adama`. (This is the single most likely routing bug if missed.)
- **"UPL OMRI"/"UPL Export":** keys are `omri` / `export` respectively.
- **No other configured grades exist.** The dropdown has exactly these 13 options (plus a
  disabled placeholder). There is no 14th grade to add.
- **Unknown/blank grade fallback:** `fgBizKey_` already coerces empty grade to `normal`.
  The router will mirror this: a record whose `grade` is blank or unrecognized routes to a
  single safe tab (proposal: keep it in the **original `Finished Goods` tab**, see §11) so
  nothing is ever silently dropped.

Grade→tab map (proposed constant `FG_GRADE_TABS` in `Code.gs`):

```js
var FG_GRADE_TABS = {
  normal:'FG - Normal', export:'FG - UPL Export', omri:'FG - UPL OMRI',
  colour:'FG - Colour', sumitomo:'FG - SUMITOMO', hemani_v:'FG - Hemani Unit V',
  lohiya:'FG - Lohiya', adama:'FG - ADMA', biostadt:'FG - Biostadt',
  sanaca:'FG - Sanaca Dubai', villacrop:'FG - Villa Crop',
  yellowstone:'FG - Yellowstone', iffco:'FG - IFFCO'
};
```

---

## 2. Deliverable 2 — Per-grade parameter / column layout

### 2.1 How a tab's columns are built today (reused mechanism)

`buildQcLayout_('qc_fg')` composes a header as: **identity columns first, then one column
per field in the field catalog, then a trailing `Final Submission` column**, with hidden
trailing `_fg_key` (and legacy `_source_pk`) columns for matching. Each field cell holds
the value on line 1 and its own entry/update timestamp on line 2 (the merged
value+timestamp cell described in the code). Wet/Dry Sieve and Moisture stack repeated
readings in their single cell.

The identity block for `qc_fg` (verbatim from `QC_IDENTITY.qc_fg`) is already exactly what
§6 asks for:

`Manufactured Date, Tested By, Batch No., Batch Start Time, Batch End Time, Product,
Grade, Dryer` — plus hidden `_fg_key`.

So each grade tab keeps this **same identity block** (Grade column retained for clarity
even though the tab is grade-specific) and differs only in the **field catalog** it uses.

### 2.2 Per-grade field catalogs (the narrowing)

Today `QC_FIELDS_FG` is a **single global catalog** holding every FG field across all
grades (core WDG + UPL Export + UPL OMRI + inputs). That is exactly the "too wide" problem.
The design introduces **per-grade field catalogs** so each tab shows only its own
parameters. The catalogs are **derived from the already-authoritative website config** so
no acceptance limits or parameter names are invented:

- **Core/shared WDG fields** come from the existing `QC_FIELDS_FG` entries
  (`fg_sulphur*`, `fg_susp*`, `fg_moisture`, `fg_bulk*`, `fg_wetSieve*`, `fg_drySieve*`,
  `fg_ph`, `fg_wettability`, `fg_foam_start`, `fg_foam_1min`).
- **Grade-specific table rows** come from `TABLE_GRADES[grade].rows` in `uplData.js`
  (ids like `adama_sulphur`, `sanaca_arsenic`, etc.) and `UPL_GRADES.export` /
  `UPL_GRADES.omri` (ids like `upl_exp_*`, `upl_omri_*`).
- **Hidden cards** per grade come from `TABLE_GRADES[grade].hiddenCards` /
  `UPL_GRADES[...].hideTests` — a field hidden for a grade is **omitted** from that grade's
  catalog so its column never appears (e.g. ADMA hides `fg_ph`, `fg_wettability`,
  `fg_drySieve`, `fg_moisture`, `fg_bulk`; its pH/Wettability instead appear as
  `adama_ph`/`adama_wettability` table rows).

Per-grade catalog contents (observation + result columns, grouped; `__M`/`__m`/`__N`/`__BR`/
`__W`/`__mass`/`__volume` formula-input columns precede each calculated result exactly as in
the current `QC_FIELDS_FG`):

- **`FG - Normal`** (core WDG only; **unchanged behavior — preserved exactly**):
  Sulphur Content (inputs N, BR, W + result), Suspensibility (inputs + result), Moisture
  Content, Bulk Density (mass, volume + result), Wet Sieve (M, m + result, stacked
  readings), Dry Sieve (M, m + result, stacked readings), pH, Wettability, Persistent
  Foaming at start, Persistent Foaming after 1 min. **No company-specific parameters.**
- **`FG - Colour`** (core WDG only; **unchanged behavior — preserved exactly**): identical
  field set to Normal. **No company-specific parameters.** (Colour differs from Normal in
  the hourly dryer "Colour/Normal/OMRI" label only, not in QC FG params — confirmed: no
  `colour` entry in `TABLE_GRADES`, no `hideTests`.)
- **`FG - UPL Export`**: core WDG (with `fg_drySieve` hidden per `UPL_GRADES.export.hideTests`)
  + the `upl_exp_*` rows: Particle >10/>6/>1 µm, Wet Sieve 160/25 µm, Dynamic Foam
  0/1/2/5 min, Wet Particle median, Alkalinity, Dispersibility, Appearance.
- **`FG - UPL OMRI`**: core WDG (with `fg_ph`, `fg_wettability` hidden) + the `upl_omri_*`
  rows: Active Content (calc), Suspension (calc), Water by KF, pH, Wettability, Particle
  >10/>6/>1 µm, Dry Sieve 500/106 µm, Dispersion self/1h/24h, Wet Sieve 160/25 µm,
  Appearance.
- **ADMA family — `FG - ADMA`, `FG - Lohiya`, `FG - Biostadt`, `FG - SUMITOMO`,
  `FG - Hemani Unit V`, `FG - IFFCO`**: Sulphur card (visible) mirrored into table +
  Suspensibility card + Wet Sieve card (visible, with the grade's label override) +
  Persistent Foaming (two readings) + grade-specific table rows `<grade>_ph`,
  `<grade>_wettability`, `<grade>_appearance`, `<grade>_drop_test`. Hidden (omitted):
  `fg_ph`, `fg_wettability`, `fg_drySieve`, `fg_moisture`, `fg_bulk`.
- **Sanaca family — `FG - Sanaca Dubai`, `FG - Villa Crop`, `FG - Yellowstone`**:
  Appearance, Sulphur (calc, ruled 78–85), pH, Wettability, Suspensibility (calc, min 80),
  Bulk Density (calc, unruled "Taped"), Arsenic Content dropdown + the visible Wet
  Sieve / Persistent Foaming cards. Hidden (omitted): `fg_ph`, `fg_wettability`,
  `fg_drySieve`, `fg_moisture`.

**Column naming** follows your §6 examples (`<Parameter> Observation` / `<Parameter>
Result` where a Pass/Fail result exists). Note the current catalog uses a single merged
value+timestamp cell per field rather than separate Observation/Result columns. **Decision
to confirm (§6 item):** either (a) keep the current proven single-column-per-field layout
(lowest risk, fastest), or (b) split into explicit `… Observation` and `… Result` columns
per parameter for the new tabs. Recommendation: **(a) for v1** to reuse the dedup/timestamp
writers verbatim; (b) is a layout-only follow-up that does not touch routing or dedup.

### 2.3 Usability (§6)

Each new tab, created by the existing `formatQcTab_` plus small additions:
freeze the header row (row 1) and the leading identity columns (through `Dryer`), enable a
filter on the header, readable column widths, wrap on long spec/label cells, IST timestamp
format (`hh:mm:ss a`) exactly as today.

---

## 3. Deliverable 3 — Exact `Code.gs` functions that change

Minimal, additive, and all behind the FG path only. **No Dryer, RM, or IP code path is
touched. No shared helper changes behavior for existing tabs.**

| Function | Change | Risk |
|---|---|---|
| **new** `FG_GRADE_TABS` const | grade key → tab name map (§1) | none (additive) |
| **new** `fgTabForGrade_(grade)` | normalize grade (lowercase/trim, blank→fallback), return tab name; unknown→original `Finished Goods` | none |
| **new** `QC_FIELDS_FG_BY_GRADE` + `fgFieldsForGrade_(grade)` | per-grade catalog derived from existing globals + `uplData` mirror (§2.2) | none (new data) |
| `buildQcLayout_(kind)` | accept optional `grade`; for `qc_fg` use `fgFieldsForGrade_(grade)` instead of the global `QC_FIELDS_FG`. **Default (no grade) returns today's exact global layout** so the original `Finished Goods` tab is byte-for-byte unchanged | low |
| the `qc_fg` snapshot writer (the `else` branch near `findOrAppendFgRowByKey_` call) | resolve `tabName = fgTabForGrade_(biz.grade)`; build layout with that grade; everything else (key match, cell writes, Final Submission) identical | low |
| `writeFgSieveReadings_` | resolve the same grade tab from `payload.biz.grade` so live sieve readings land in the grade tab on the same `_fg_key` row | low |
| `writeFgMoistureReadings_` (the live moisture writer) | same grade-tab resolution | low |
| `initQcTabs` | additionally ensure each `FG_GRADE_TABS` tab + header exists (idempotent `getOrCreateSheet_` + `ensureHeader_`) | none |

Untouched: `syncTick`, pull/ack protocol, `_SyncState` ledger handling, retry/lock logic,
`ensureHeader_` (reused as-is — only ever appends blank trailing headers), all Dryer
functions, RM/IP writers, the trigger SQL.

**No new field mapping is inserted into the middle of `QC_FIELDS_FG`** (§10): the global
catalog stays as-is for the original tab; grade tabs get their own catalogs. No reorder, no
rename, no overwrite of existing headers.

---

## 4. Deliverable 4 — Timestamp, row-matching, dedup behavior (preserved)

- **Row matching:** unchanged. `fgBizKey_` (date|batch|product|grade|dryer) → hidden
  `_fg_key` column, matched by `findOrAppendFgRowByKey_`. Because grade is in the key and
  the tab is now grade-specific, every row in a grade tab shares that grade; the key still
  uniquely identifies the business record across date/batch/product/dryer within it.
- **Dedup / idempotency:** unchanged. The outbox deterministic `event_id`, the `_SyncState`
  event ledger (lives in the Dryer book, loaded by `loadProcessed_`), the per-event ack,
  retry, and `REPLAY_FORCE_WRITE` gating all operate identically — routing only changes
  *which* tab a given `_fg_key` row lives in. Repeated delivery/replay rewrites the same
  cell content on the same row (no duplicate rows, no duplicate readings).
- **Timestamps:** unchanged. Per-field entry/update times come from the `field_change`
  events (trigger-stamped, IST), the `Final Submission` column from the snapshot's
  `created_at`, repeated sieve/moisture readings keep their website-recorded IST times.
  No sync timestamp ever replaces an entry timestamp; no new timestamps are fabricated on
  retry/replay. Dryer timestamp/edit-history behavior is completely untouched.
- **Partial-update safety (§8):** unchanged. The snapshot writer only writes cells for keys
  present in the catalog; the existing "don't overwrite a valid value with blank" behavior
  of the writers is preserved. A missing field in an incoming event does not erase an
  existing observation.

---

## 5. Deliverable 5 — Impact assessment (shared Dryer + QC system)

- **Dryer Operator:** zero impact. No Dryer function, tab, mapping, spreadsheet id, or
  trigger is touched. The Dryer spreadsheet (`SPREADSHEET_ID_DRYER`) is never opened by the
  FG changes. `_SyncState` ledger (in the Dryer book) is read exactly as today.
- **QC Raw Material / In-Process:** zero impact. Their catalogs, tabs, and writers are
  untouched; `buildQcLayout_` only branches on `grade` for `qc_fg`.
- **Original `Finished Goods` tab:** preserved as the unchanged historical record. With
  forward-only routing (§6), new records go to grade tabs and the original tab stops
  receiving *new* grade rows — but **no existing row is modified, cleared, or moved**, and
  blank/unknown-grade records continue to land there as a safe fallback.
- **Edge Functions / pull-ack protocol / outbox / triggers:** zero change. No SQL migration
  is required for the core feature (routing is entirely in Apps Script reading the existing
  `grade`). The only server interaction is the *existing* `sheets_sync_requeue_qc_fg()`,
  used solely if an approved backfill is later run.
- **Trigger schedule:** unchanged (single 1-minute `syncTick`). No new trigger.

---

## 6. Deliverable 6 — Test-copy implementation plan (§13)

1. **Backup:** File → Make a copy of the production QC spreadsheet → "QC Records (TEST
   COPY)". (The original is never touched.) Optionally copy the Dryer book too, though the
   FG change never writes to it.
2. **Isolated Apps Script:** a **separate test Apps Script project** with its own Script
   Properties pointing `SPREADSHEET_ID_QC` at the TEST COPY. Production Script Properties,
   spreadsheet ids, and triggers remain unchanged. Point `PULL_URL`/`ACK_URL` at a test
   Edge Function deployment, or drive the test with synthetic pulled batches so **no live
   production submission is used as test data**.
3. Paste the modified `Code.gs` into the test project; run `initQcTabs` → all 13 grade tabs
   + the three original QC tabs appear with correct headers.
4. Feed **synthetic representative batches for every grade**, including Normal and Colour,
   through the test pull (snapshot + field_change + sieve/moisture readings).
5. Verify each record lands in the **correct grade tab** (ADMA→`FG - ADMA`, etc.; blank
   grade→fallback).
6. Verify observations, calculated Sulphur/Suspensibility results, Pass/Fail, and IST
   timestamps match the source.
7. Replay the same events + retries → **no duplicate rows, no duplicate readings**.
8. Confirm the copied original `Finished Goods`, Raw Material, In-Process, and Dryer tabs
   are unchanged.
9. Confirm Dryer sync + timestamp editing still work in the test copy.
10. Run `initQcTabs` / tab creation **multiple times** → idempotent (no dup tabs/headers).
11. Write to one grade's tab → confirm **no other grade's tab changes**.

---

## 7. Deliverable 7 — Rollback plan (§14)

- **Revert Apps Script:** restore the previous `Code.gs` version (Apps Script keeps version
  history; or re-paste the archived copy). This immediately stops grade-tab routing — the
  single-`Finished Goods`-tab writer returns.
- **Stop routing without full revert:** set a Script Property `FG_GRADE_ROUTING=off` (the
  new `fgTabForGrade_` checks it and returns `'Finished Goods'`), so records resume landing
  in the original tab. (Guard flag included in the implementation for exactly this.)
- **Preserve new-tab data:** rollback **never deletes the new grade tabs** — their rows stay
  for review.
- **Duplicate prevention on resume:** the `_fg_key` + `_SyncState` dedup means resuming
  either path rewrites the same row; it does not create duplicates. If both the original tab
  and a grade tab hold a row for the same batch after a back-and-forth, they are distinct
  tabs and neither is corrupted; de-dup across tabs (if ever wanted) is a manual, reviewed
  step, not automatic.
- **Config:** production Script Properties, spreadsheet ids, and triggers are never changed,
  so there is nothing to restore there.
- **Verify:** confirm Dryer and the three original QC tabs still sync after rollback.

---

## 8. Historical backfill — separate, optional, NOT run now (§12)

Forward-only first: only new/updated FG records route to grade tabs; the original
`Finished Goods` tab and its history stay exactly as-is. **No `sheets_sync_requeue_qc_fg()`,
no replay, no reset/rebuild is run.**

If backfill is approved later (separately), the safe procedure reuses the existing,
proven replay path **on the test copy first**: run `rebuildFinishedGoodsTab()`-style tab
creation for grade tabs (archive-not-delete semantics), set `REPLAY_FORCE_WRITE=1`, then
`select sheets_sync_requeue_qc_fg();` — the existing FG events re-serve and route by grade
into the grade tabs, matched by the same `_fg_key` so no duplicates. The original records,
timestamps, identities, and dedup are retained; nothing is deleted or rewritten. This is
documented as a follow-up, pending its own approval.

---

## 9. Open items needing your confirmation before implementation

1. **ADMA key** is `adama` in code — confirm the `FG - ADMA` tab routes on `adama`.
2. **Column style for new tabs:** keep today's single merged value+timestamp cell per field
   (recommended, lowest risk), or split into explicit `… Observation` / `… Result` columns.
3. **Fallback tab** for blank/unknown grade: keep in original `Finished Goods` (recommended)
   vs. a dedicated `FG - Unassigned` tab.
4. **Grade column in grade tabs:** keep it (recommended, clarity) or drop it as redundant.
5. Confirm backfill stays **out of scope** for the first implementation (forward-only).

On approval I will implement and test strictly in the isolated test copy and report files
changed, tests run, timestamp behavior verified, duplicate-prevention results, and
confirmation that no historical production data was deleted or overwritten.
