# Google Sheets Sync — Inspection & Field-Mapping Report

Read-only inspection of the Dryer Operator and Quality Control modules, to ground the
planned one-way Supabase → Google Sheets reporting + field-change-history integration.
No source files were modified; this document is the only output.

Repository root: `c:\Users\tokek\Nashik JSCI\shakti-synergetics`
Stack: React 18 + Vite 6, `@supabase/supabase-js` v2, plain CSS. No test runner, no
lint-in-build, no TypeScript on the client (only the Edge Function is TS/Deno).
Supabase migrations are plain SQL run by hand in the Supabase SQL Editor (not an
automated migration tool); numbering is 001–020 with 008/009/019 absent.

---

## 0. Scope confirmation

**In scope** (per the task):

- **Dryer Operator** — `src/components/DryerSection.jsx` (New + Old dryer, shared form).
- **Quality Control** — `src/components/QualityCheck/QualityCheck.jsx` with its three
  tabs: Raw Materials (`rm`), In-Process (`ip`), Finished Goods (`fg`).
- **Production → Activity** — `src/components/ProductionActivity.jsx` (read-only live
  mirror; relevant because it already consumes the two draft tables).

**Out of scope** (confirmed by reading their save handlers — each writes to its own
unrelated tables, and none is named in the task):

- `ThermpackJobCard.jsx` → `thermopack_job_cards`, `motor_amp_status`.
- `SlurrySection.jsx` / `SlurryOperator.jsx` / `SlurryConsumption.jsx` →
  `process_input_saves`, `process_job_cards`, `slurry_operator_job_cards`,
  `slurry_operator_motor_amp`, `slurry_consumption`.
- `RawMaterialView.jsx` — a **separate** "Raw Material ENTRY" stock/balance form (NOT
  the QC Raw Materials tab). Its `handleSubmit` only calls `alert('Raw Material entry
  saved!')` — **it does not touch Supabase at all** (local `useState`, no persistence).
  It shares no table with the QC `rm` tab and is out of scope.
- `BatchTraceability.jsx`, `JobCardsView.jsx`, login/header components — out of scope.

> Naming caution: "Raw Material" is overloaded. The QC Raw Materials data this task
> targets lives in `quality_control_records` with `tab = 'rm'` (written by
> `QualityCheck.jsx`), **not** in `RawMaterialView.jsx`.

---

## 1. Confirmed table / column names (verbatim from SQL)

### 1.1 `dryer_logs` — permanent Dryer "Save Log Sheet" record (migration 003)

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | `gen_random_uuid()` |
| `created_at` | timestamptz | `now()` |
| `dryer_type` | text NOT NULL | `'new'` or `'old'` |
| `date` | date | production date |
| `shift` | text | `'Day'` / `'Night'` |
| `id_blower_dp` | text | ID blower DP |
| `id_blower_mr` | text | ID blower MR |
| `fd_blower_dp` | text | FD blower DP |
| `fd_blower_mr` | text | FD blower MR |
| `chamber_dp` | text | **IFBD** DP (column labelled "IFBD" in SQL; UI field is `ifbd_dp`) |
| `chamber_mr` | text | **IFBD** MR (UI field is `ifbd_mr`) |
| `fbd_pct_dp` | text | FBD % DP |
| `fbd_pct_mr` | text | FBD % MR |
| `batch_no` | text | footer batch no. |
| `calibration_due` | date | |
| `calibration_sensors` | jsonb | `{ inlet:{temp,sensor}, outlet:{...}, ifbd:{...}, fbd:{...}, chamber:{...} }` |
| `total_production` | numeric | kg |
| `incharge` | text | |
| `operator` | text | |
| `log_rows` | jsonb | 24 hourly rows (see §1.2 for the per-row key shape) |

> **Column/field-name mismatch (verified):** the UI blower field `ifbd_dp`/`ifbd_mr`
> is written into the DB columns **`chamber_dp`/`chamber_mr`** by `handleSubmit`
> (`chamber_dp: form.ifbd_dp, chamber_mr: form.ifbd_mr`). There is **no** separate
> `ifbd_dp` column in `dryer_logs`. Any sync must map against the DB column name.

### 1.2 Per-hour row keys inside `dryer_logs.log_rows` and `dryer_hourly_draft.values`

From `emptyRow()` in `DryerSection.jsx` (both the final log's `log_rows[]` and the
draft's `values` jsonb use the same keys):

`temp_inlet, temp_outlet, temp_actual, temp_fbd1, temp_fbd2, temp_chamber,
atomizer_freq, feed_fc, pressure, pt_temp, batch_no, bags_per_hr, bag_size_wt,
kg_per_hr, colour, id_frequency, remarks, timestamp` (+ a client-only `saved` boolean
that is stripped before the draft upsert; `timestamp` is a display-only en-IN 12-hour
string, never used for ordering/expiry).

The 24 hour labels (`TIME_SLOTS`, chronological) are:
`08:00 … 23:00, 00:00 … 07:00`.

### 1.3 `dryer_hourly_draft` — shared cross-device per-hour draft (migration 018)

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `dryer_type` | text NOT NULL | `'new'` / `'old'` |
| `log_date` | date NOT NULL | the production date (`form.date`) |
| `hour` | text NOT NULL | TIME_SLOT label e.g. `'08:00'` |
| `shift` | text | `'Day'`/`'Night'`/null |
| `values` | jsonb | the hourly field values (keys per §1.2) |
| `operator` | text | may be null |
| `updated_at` | timestamptz | `now()` |
| `last_saved_at` | timestamptz | `now()`; **expiry basis** (24 h hide-not-delete) |
| — | UNIQUE | `(dryer_type, log_date, hour)` — upsert key |

View: `dryer_hourly_draft_active` (`security_invoker=true`) = rows with
`last_saved_at > now() - interval '24 hours'`. Table is in the `supabase_realtime`
publication with `replica identity full`.

### 1.4 `quality_control_records` — permanent QC record (migration 006)

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `created_at` | timestamptz | `now()` |
| `tab` | text | `'rm'` \| `'ip'` \| `'fg'` |
| `date` | date | |
| `tested_by` | text | |
| `values` | jsonb | all observation values keyed by parameter id |

All QC observation/calculated values live inside the single `values` jsonb (no typed
columns on the base table). Named columns are provided by the views in §1.6.

### 1.5 `qc_activity_draft` — live Finished-Goods feed to Activity (migration 020)

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `dryer` | text NOT NULL | `'ND1'` \| `'ND2'` |
| `log_date` | date NOT NULL | FG report date |
| `grade` | text NOT NULL | `'normal'` \| `'export'` \| `'omri'` \| `'colour'` |
| `product` | text | FG product label |
| `batch_no` | text | |
| `moisture_pct` | numeric | final moisture % |
| `suspensibility_pct` | numeric | computed suspensibility result |
| `wet_sieve_log` | jsonb | default `'[]'`; entries `{ result, status, time, targetLabel }` |
| `dry_sieve_log` | jsonb | default `'[]'`; same entry shape |
| `tested_by` | text | |
| `updated_at` | timestamptz | |
| `last_saved_at` | timestamptz | expiry basis |
| — | UNIQUE | `(dryer, log_date, grade)` — upsert key |

View: `qc_activity_draft_active` (`security_invoker=true`), 24 h filter. In the
`supabase_realtime` publication with `replica identity full`.

> Note the key difference between the two QC tables: `qc_activity_draft` has **typed,
> named columns** (easy to sync directly), whereas `quality_control_records` stores
> everything in `values` jsonb (sync via the views or by reading jsonb keys).

### 1.6 QC views (migration 013) — stored vs derived

All views are plain `SELECT` over `quality_control_records`; they only unpack the
`values` jsonb into named columns and cast to `::numeric` where appropriate. **Every
view column is derived from a stored jsonb key** — nothing is recomputed in SQL
(no formulas), so the values match exactly what the client stored.

- `qc_raw_materials` — `WHERE tab='rm'` (Sulphur Powder, Ligno, China Clay, DN/Gujmol,
  Coal, Micro Media).
- `qc_in_process` — `WHERE tab='ip'` (Solid Content, Sulphur, Suspensibility, Wet
  Sieve + `ip_mill_rows` as raw jsonb).
- `qc_in_process_mills` — unnests `ip_mill_rows` → one row per mill.
- `qc_finished_goods` — `WHERE tab='fg'` (core WDG tests + UPL Export + UPL OMRI).
- `qc_all` — all three tabs combined, tab-irrelevant columns NULL.

The complete `values`-key → view-column list is embedded in the field map (§4).

**Stored vs calculated across the schema:**

- **Dryer hourly numbers** (temps, freq, kg/hr, etc.): entered by the operator, stored
  as-is (text in `dryer_logs.log_rows` / `dryer_hourly_draft.values`).
- **QC formula results** (Moisture, Sulphur, Suspensibility, Wet/Dry Sieve, Bulk
  Density, Purity, Mesh Size): calculated **in the browser** by
  `src/utils/qualityUtils.js` and `FormulaCalculator.jsx`, then the *computed result*
  is scraped from the DOM (`collectReportValues()`) and stored under its test id in
  `quality_control_records.values`. The DB stores the already-computed number — it does
  **not** store the raw inputs (W, w, N, BR, …) and does not recompute.
- **UPL Pass/Fail status** (incl. **UPL OMRI dry-sieve status**): computed in the
  browser by `evaluate(value, rule)` using the rules in `src/data/uplData.js`. The
  status is **NOT stored** in `quality_control_records` — only the raw measured value
  (e.g. `upl_omri_ds_500`) is stored. (The *sieve-log* entries in `qc_activity_draft`
  do carry a `status` string per recorded entry — see §4.4.)

---

## 2. Save-handler trace (exact paths)

### 2.1 Dryer per-hour Save (💾 button, per row) — DRAFT

- File: `src/components/DryerSection.jsx`, `saveRow(i)`.
- Writes: `supabase.from('dryer_hourly_draft').upsert({ dryer_type, log_date, hour,
  shift, operator, values:{...fields, timestamp}, updated_at, last_saved_at },
  { onConflict: 'dryer_type,log_date,hour' })`.
- Semantics: one row per `(dryer_type, log_date, hour)`, last-write-wins per hour.
  Strips client-only `saved`; stamps a display `timestamp`. On success marks the row
  `saved:true` locally. Requires `form.date`.
- **Draft side of the boundary.** Cross-device: on date change the form loads
  non-expired remote hours from `dryer_hourly_draft` (non-clobbering merge).

### 2.2 Dryer final "Save Log Sheet" (form submit) — FINAL/PERMANENT

- File: `src/components/DryerSection.jsx`, `handleSubmit(e)` (button text
  "Save Log Sheet / लॉग शीट सहेजें", `type="submit"`).
- Writes: `supabase.from('dryer_logs').insert([{ ...all meta..., calibration_sensors,
  total_production: parseFloat|null, log_rows: form.rows }])`.
- Semantics: a single **INSERT** (append-only; not an upsert) of the whole log sheet
  including all 24 rows. On success calls `onClearDraft()` (clears the localStorage
  draft only; does **not** delete `dryer_hourly_draft` rows — those expire by 24 h).
- Field remap on write: `chamber_dp ← form.ifbd_dp`, `chamber_mr ← form.ifbd_mr`
  (see §1.1).
- **Final side of the boundary.** `dryer_logs` is the authoritative permanent record;
  `dryer_hourly_draft` is the transient shared draft. The two are independent writes.

### 2.3 QC — Raw Materials (`rm`) tab

- **No Supabase write and no finalize of its own.** The RM tab shares the single
  "Print / Download" button with all tabs, but `handlePrint()` only saves to Supabase
  when `activeTab === 'fg'`; for `rm` it calls `doPrint()` directly (print only, no DB
  write). RM values persist solely as a localStorage draft via `useDraft`
  (`draft:<uid>:qc:rm`).
- Consequence for this task: there is **no server-side RM record** today unless the
  schema/handler is extended. (The `qc_raw_materials` view exists but will be empty
  until some `tab='rm'` row is inserted — which the current UI never does.) Flagged in §6.

### 2.4 QC — In-Process (`ip`) tab

- **Same as RM: no Supabase write.** `handlePrint()` → `doPrint()` (print only) for
  `ip`. Values persist only as a localStorage draft (`draft:<uid>:qc:ip`), including
  `millRows`, `suspInputs`. No `tab='ip'` row is ever inserted by the current UI.
  Flagged in §6.

### 2.5 QC — Finished Goods (`fg`) tab — the only QC Supabase writer

Two distinct writes:

**(a) Permanent save — `handlePrint()` (button "Print / Download", `onClick={handlePrint}`):**

- Guarded to `activeTab === 'fg'` only; in-flight guard (`qcSaving`); double-submit
  guard via `lastSavedSig`.
- Scrapes the live DOM with `collectReportValues()` so the saved record equals the
  printout (formula-card results numeric-only, single-spec inputs, spec-group inputs,
  UPL inputs — keyed by `data-formula-card` / `data-test-id` / `data-param-id` /
  `data-upl-id`).
- Writes: `supabase.from('quality_control_records').insert([{ tab:'fg', date, tested_by,
  values:{ ...captured, date, shift:null, batch_no, time, brand, product:fgSelected,
  grade:uplGrade, dryer:fgDryer } }])`.
- On DB error it **does NOT print** (`return` before `doPrint()`); on success it prints.
  **This is the authoritative FG finalize.** Only the **active dryer's** values are saved
  per click (so saved == printed).
- `shift` is always stored `null` (FG form has no shift input today).

**(b) Live draft push — `pushQcActivity(override)`:**

- Writes: `supabase.from('qc_activity_draft').upsert(row, { onConflict:
  'dryer,log_date,grade' })`.
- Fire-and-forget: errors are swallowed/`console.warn`, never block the UI.
- Triggered: (1) each sieve **"+ Record"** click (`recordSieve()` passes
  `{ wetLog }` / `{ dryLog }` override); (2) a **700 ms-debounced** `useEffect` when FG
  `dryer` / `date` / `uplGrade` / `batchNo` / `fg_moisture` / `suspResult` change.
  Requires a date to key the row.

**QC draft-vs-final boundary:** `qc_activity_draft` (live, transient, 24 h expiry, FG
only) is the draft; `quality_control_records` (`tab='fg'`) is the permanent finalize on
Print/Download. For RM and IP there is currently **no finalize path at all**.

---

## 3. RLS policies, roles, and triggers

### 3.1 Roles

- Supabase Auth via phone OTP (WhatsApp through the `sms-hook` Edge Function). Logged-in
  users run as the Postgres **`authenticated`** role; unauthenticated as **`anon`**.
- Application-level roles live in `app_users` (migration 007): `role` (`'admin'` /
  `'operator'` / and a legacy `'Chemist'` value fixed in 016) and a `sections` jsonb
  (`["all"]` for admins, else short keys like `"quality"`). This is **app-side gating
  in `App.jsx`**, not database RLS. RLS on the data tables is permissive (`true`) for
  both roles.

### 3.2 RLS policies on the tables in scope

| Table | Policy (role → cmd → predicate) |
|---|---|
| `dryer_logs` | `anon_insert_dryer` (anon INSERT, check true); `anon_select_dryer` (anon SELECT true). **No `authenticated` policy** — see §6. |
| `dryer_hourly_draft` | `authenticated` + `anon` policies for INSERT / UPDATE / SELECT, all `true` (UPDATE needed because the per-hour Save is an UPSERT). |
| `quality_control_records` | `anon_insert_qc` + `anon_select_qc` (006); `authenticated_insert_qc` + `authenticated_select_qc` added in 013. All `true`. |
| `qc_activity_draft` | `authenticated` + `anon` for INSERT / UPDATE / SELECT, all `true`. |
| `app_users` | `public_read_app_users` (anon SELECT true). |
| `otp_codes` | `anon_all_otp` (anon ALL true). |

### 3.3 Triggers / functions / webhooks already present

- **None relevant to data sync.** A repo-wide scan of `supabase/migrations/*.sql` for
  `trigger`, `create function`, `pg_net`, `http_`, `webhook`, `outbox`,
  `supabase_functions`, and `vault.` returned **no matches**. There are no database
  triggers, no outbox/change tables, and no `pg_net`/`http` extensions wired up. The
  only server-side logic is the `sms-hook` Edge Function (§5).
- Realtime publication `supabase_realtime` is used by the two draft tables (018/020);
  both set `replica identity full`.

---

## 4. FIELD-MAPPING report

Target spreadsheet names/tabs below are **proposals** for the downstream Apps Script
(Supabase remains the source of truth); adjust to the operators' preferred workbook
layout. Two logical workbooks are proposed: **Dryer Operator** and **Quality Control**.

### 4.1 Dryer Operator → workbook "Dryer Operator"

Hourly rows come from `dryer_logs.log_rows[]` (final) and/or `dryer_hourly_draft.values`
(live). The per-hour keys are identical in both; the table lists each once with both
sources noted. "Destination tab" assumes one row per (date, dryer, hour).

| UI section | UI field | Supabase table | Supabase column | target spreadsheet | destination tab |
|---|---|---|---|---|---|
| Dryer meta | Date | `dryer_logs` / `dryer_hourly_draft` | `date` / `log_date` | Dryer Operator | Log Sheets |
| Dryer meta | Shift | `dryer_logs` / `dryer_hourly_draft` | `shift` | Dryer Operator | Log Sheets |
| Dryer meta | Dryer (New/Old) | `dryer_logs` / `dryer_hourly_draft` | `dryer_type` | Dryer Operator | Log Sheets |
| Hourly row | Time slot | `dryer_hourly_draft` | `hour` (final: array index of `log_rows`) | Dryer Operator | Hourly Readings |
| Hourly row | Temp Inlet | `dryer_logs.log_rows[].*` / `dryer_hourly_draft.values.*` | `temp_inlet` | Dryer Operator | Hourly Readings |
| Hourly row | Temp Outlet | same | `temp_outlet` | Dryer Operator | Hourly Readings |
| Hourly row | Temp Actual | same | `temp_actual` | Dryer Operator | Hourly Readings |
| Hourly row | Temp IFBD | same | `temp_fbd1` | Dryer Operator | Hourly Readings |
| Hourly row | Temp FBD | same | `temp_fbd2` | Dryer Operator | Hourly Readings |
| Hourly row | Temp Chamber | same | `temp_chamber` | Dryer Operator | Hourly Readings |
| Hourly row | Atomizer Freq. | same | `atomizer_freq` | Dryer Operator | Hourly Readings |
| Hourly row | Feed F.C. | same | `feed_fc` | Dryer Operator | Hourly Readings |
| Hourly row | Feed Pressure | same | `pressure` | Dryer Operator | Hourly Readings |
| Hourly row | Pt. Temp | same | `pt_temp` | Dryer Operator | Hourly Readings |
| Hourly row | Batch No. | same | `batch_no` | Dryer Operator | Hourly Readings |
| Hourly row | No. of Bag Per Hours | same | `bags_per_hr` | Dryer Operator | Hourly Readings |
| Hourly row | Bag Size By Wt. | same | `bag_size_wt` | Dryer Operator | Hourly Readings |
| Hourly row | Kg./Hour Production | same | `kg_per_hr` | Dryer Operator | Hourly Readings |
| Hourly row | Colour/Normal/OMRI | same | `colour` | Dryer Operator | Hourly Readings |
| Hourly row | I.D. Frequency | same | `id_frequency` | Dryer Operator | Hourly Readings |
| Hourly row | Remarks | same | `remarks` | Dryer Operator | Hourly Readings |
| Hourly row | Timestamp (display) | `dryer_hourly_draft.values` | `timestamp` (display-only) | Dryer Operator | Hourly Readings |
| Blower bar | ID Blower DP | `dryer_logs` | `id_blower_dp` | Dryer Operator | Log Sheets |
| Blower bar | ID Blower MR | `dryer_logs` | `id_blower_mr` | Dryer Operator | Log Sheets |
| Blower bar | FD Blower DP | `dryer_logs` | `fd_blower_dp` | Dryer Operator | Log Sheets |
| Blower bar | FD Blower MR | `dryer_logs` | `fd_blower_mr` | Dryer Operator | Log Sheets |
| Blower bar | IFBD DP | `dryer_logs` | **`chamber_dp`** (UI `ifbd_dp`) | Dryer Operator | Log Sheets |
| Blower bar | IFBD MR | `dryer_logs` | **`chamber_mr`** (UI `ifbd_mr`) | Dryer Operator | Log Sheets |
| Blower bar | FBD % DP | `dryer_logs` | `fbd_pct_dp` | Dryer Operator | Log Sheets |
| Blower bar | FBD % MR | `dryer_logs` | `fbd_pct_mr` | Dryer Operator | Log Sheets |
| Footer | Batch No. | `dryer_logs` | `batch_no` | Dryer Operator | Log Sheets |
| Footer | Calibration Due Date | `dryer_logs` | `calibration_due` | Dryer Operator | Log Sheets |
| Footer | Calibration sensors (5× temp+sensor) | `dryer_logs` | `calibration_sensors` (jsonb: inlet/outlet/ifbd/fbd/chamber → {temp,sensor}) | Dryer Operator | Calibration |
| Footer | Total Production (kg) | `dryer_logs` | `total_production` | Dryer Operator | Log Sheets |
| Footer | Incharge | `dryer_logs` | `incharge` | Dryer Operator | Log Sheets |
| Footer | Operator | `dryer_logs` / `dryer_hourly_draft` | `operator` | Dryer Operator | Log Sheets |

### 4.2 QC Raw Materials (`tab='rm'`) → workbook "Quality Control", tab "Raw Materials"

Supabase column = the key inside `quality_control_records.values` (view column in
`qc_raw_materials` shown in parentheses). **All stored as entered / browser-calculated;
none recomputed in SQL.**

| UI section | UI field | Supabase table | Supabase column (jsonb key → view col) | target spreadsheet | destination tab |
|---|---|---|---|---|---|
| RM meta | Date | `quality_control_records` | `date` | Quality Control | Raw Materials |
| RM meta | Tested By | `quality_control_records` | `tested_by` | Quality Control | Raw Materials |
| Sulphur Powder | Purity % (calc) | `quality_control_records` | `sulphurPowder_purity` (→ `sp_purity_pct`) | Quality Control | Raw Materials |
| Sulphur Powder | Mesh Size % (calc) | `quality_control_records` | `sulphurPowder_meshSize` (→ `sp_mesh_size_pct`) | Quality Control | Raw Materials |
| Ligno | pH | `quality_control_records` | `ligno_ph` (→ `ligno_ph`) | Quality Control | Raw Materials |
| Ligno | Solubility | `quality_control_records` | `ligno_solubility` (→ `ligno_solubility`) | Quality Control | Raw Materials |
| Ligno | Moisture % | `quality_control_records` | `ligno_moisture` (→ `ligno_moisture_pct`) | Quality Control | Raw Materials |
| China Clay | pH | `quality_control_records` | `clay_ph` (→ `clay_ph`) | Quality Control | Raw Materials |
| China Clay | Sedimentation 10 min (ml) | `quality_control_records` | `clay_sed10` (→ `clay_sedimentation_10min_ml`) | Quality Control | Raw Materials |
| China Clay | Sedimentation 30 min (ml) | `quality_control_records` | `clay_sed30` (→ `clay_sedimentation_30min_ml`) | Quality Control | Raw Materials |
| China Clay | Moisture % | `quality_control_records` | `clay_moisture` (→ `clay_moisture_pct`) | Quality Control | Raw Materials |
| DN/Gujmol | pH | `quality_control_records` | `dn_ph` (→ `dn_ph`) | Quality Control | Raw Materials |
| DN/Gujmol | Solubility | `quality_control_records` | `dn_solubility` (→ `dn_solubility`) | Quality Control | Raw Materials |
| DN/Gujmol | Moisture % | `quality_control_records` | `dn_moisture` (→ `dn_moisture_pct`) | Quality Control | Raw Materials |
| DN/Gujmol | Solid Content % | `quality_control_records` | `dn_solid` (→ `dn_solid_content_pct`) | Quality Control | Raw Materials |
| Coal | Moisture % | `quality_control_records` | `coal_moisture` (→ `coal_moisture_pct`) | Quality Control | Raw Materials |
| Micro Media | Density g/cc | `quality_control_records` | `mm_density` (→ `mm_density_gcc`) | Quality Control | Raw Materials |
| Micro Media | Diameter mm | `quality_control_records` | `mm_diameter` (→ `mm_diameter_mm`) | Quality Control | Raw Materials |
| Micro Media | Finish | `quality_control_records` | `mm_finish` (→ `mm_finish`) | Quality Control | Raw Materials |
| RM header (print meta) | Brand/Type | — | not persisted today (localStorage only) | Quality Control | Raw Materials |
| RM header (print meta) | Supplier / Invoice No / Batch No / Time | — | not persisted today (localStorage only) | Quality Control | Raw Materials |

> ⚠️ RM rows **do not exist in the DB today** (§2.3). This mapping is valid only once an
> RM finalize path is added — see §6.

### 4.3 QC In-Process (`tab='ip'`) → workbook "Quality Control", tab "In-Process"

| UI section | UI field | Supabase table | Supabase column (jsonb key → view col) | target spreadsheet | destination tab |
|---|---|---|---|---|---|
| IP meta | Date | `quality_control_records` | `date` | Quality Control | In-Process |
| IP meta | Tested By | `quality_control_records` | `tested_by` | Quality Control | In-Process |
| Solid Content | Result % (calc, Moisture formula) | `quality_control_records` | `ip_moisture_calc` (→ `solid_content_pct`) | Quality Control | In-Process |
| Sulphur Content | Result % (calc) | `quality_control_records` | `ip_sulphur_calc` (→ `sulphur_content_pct`) | Quality Control | In-Process |
| Suspensibility | Result % (calc) | `quality_control_records` | `ip_susp_calc` (→ `suspensibility_pct`) | Quality Control | In-Process |
| Wet Sieve | Result % (calc) | `quality_control_records` | `ip_wetsieve_calc` (→ `wet_sieve_pct`) | Quality Control | In-Process |
| Mill-wise Suspensibility | Rows [{mill, br, flowRate, pass}] | `quality_control_records` | `ip_mill_rows` (jsonb; → `qc_in_process_mills` one row per mill) | Quality Control | In-Process Mills |

> ⚠️ IP rows also **do not exist in the DB today** (§2.4). Same caveat as RM.

### 4.4 QC Finished Goods (`tab='fg'`) → workbook "Quality Control", tab "Finished Goods"

Permanent source: `quality_control_records.values` (view `qc_finished_goods`). The live
feed `qc_activity_draft` carries a subset (noted). **No status recomputation in SQL.**

| UI section | UI field | Supabase table | Supabase column (jsonb key → view col) | target spreadsheet | destination tab |
|---|---|---|---|---|---|
| FG meta | Date | `quality_control_records` | `date` (also `values.date`) | Quality Control | Finished Goods |
| FG meta | Tested By | `quality_control_records` | `tested_by` | Quality Control | Finished Goods |
| FG meta | Dryer (ND1/ND2) | `quality_control_records` | `dryer` (→ `fg_dryer`) | Quality Control | Finished Goods |
| FG meta | Shift | `quality_control_records` | `shift` (→ `fg_shift`; always null today) | Quality Control | Finished Goods |
| FG meta | Batch No. | `quality_control_records` | `batch_no` (→ `fg_batch_no`) | Quality Control | Finished Goods |
| FG meta | Time | `quality_control_records` | `time` (→ `fg_time`) | Quality Control | Finished Goods |
| FG meta | Brand/Type | `quality_control_records` | `brand` (→ `fg_brand`) | Quality Control | Finished Goods |
| FG meta | Product | `quality_control_records` | `product` (→ `fg_product`, = `fgSelected` id) | Quality Control | Finished Goods |
| FG meta | Grade | `quality_control_records` | `grade` (→ `fg_grade`) | Quality Control | Finished Goods |
| Core WDG | Sulphur Content % (calc) | `quality_control_records` | `fg_sulphur` (→ `sulphur_content_pct`) | Quality Control | Finished Goods |
| Core WDG | Suspensibility % (calc) | `quality_control_records` | `fg_susp` (→ `suspensibility_pct`) | Quality Control | Finished Goods |
| Core WDG | Moisture % (direct input) | `quality_control_records` | `fg_moisture` (→ `moisture_pct`) | Quality Control | Finished Goods |
| Core WDG | Bulk Density g/cc (calc) | `quality_control_records` | `fg_bulk` (→ `bulk_density_gcc`) | Quality Control | Finished Goods |
| Core WDG | Wet Sieve % (calc) | `quality_control_records` | `fg_wetSieve` (→ `wet_sieve_pct`) | Quality Control | Finished Goods |
| Core WDG | Dry Sieve % (calc) | `quality_control_records` | `fg_drySieve` (→ `dry_sieve_pct`) | Quality Control | Finished Goods |
| Core WDG | pH | `quality_control_records` | `fg_ph` (→ `ph`) | Quality Control | Finished Goods |
| Core WDG | Wettability (sec) | `quality_control_records` | `fg_wettability` (→ `wettability_sec`) | Quality Control | Finished Goods |
| Core WDG | Persistent Foam at start (ml) | `quality_control_records` | `fg_foam_start` (→ `foam_start_ml`) | Quality Control | Finished Goods |
| Core WDG | Persistent Foam 1 min (ml) | `quality_control_records` | `fg_foam_1min` (→ `foam_1min_ml`) | Quality Control | Finished Goods |
| UPL Export | Particle >10µm % | `quality_control_records` | `upl_exp_ps_10` (→ `upl_exp_particle_gt10um_pct`) | Quality Control | FG — UPL Export |
| UPL Export | Particle >6µm % | `quality_control_records` | `upl_exp_ps_6` (→ `upl_exp_particle_gt6um_pct`) | Quality Control | FG — UPL Export |
| UPL Export | Particle >1µm % | `quality_control_records` | `upl_exp_ps_1` (→ `upl_exp_particle_gt1um_pct`) | Quality Control | FG — UPL Export |
| UPL Export | Wet Sieve 160µm % | `quality_control_records` | `upl_exp_ws_160` (→ `upl_exp_wet_sieve_160um_pct`) | Quality Control | FG — UPL Export |
| UPL Export | Wet Sieve 25µm % | `quality_control_records` | `upl_exp_ws_25` (→ `upl_exp_wet_sieve_25um_pct`) | Quality Control | FG — UPL Export |
| UPL Export | Dynamic Foam 0 min (ml) | `quality_control_records` | `upl_exp_df_0` (→ `upl_exp_foam_0min_ml`) | Quality Control | FG — UPL Export |
| UPL Export | Dynamic Foam 1 min (ml) | `quality_control_records` | `upl_exp_df_1` (→ `upl_exp_foam_1min_ml`) | Quality Control | FG — UPL Export |
| UPL Export | Dynamic Foam 2 min (ml) | `quality_control_records` | `upl_exp_df_2` (→ `upl_exp_foam_2min_ml`) | Quality Control | FG — UPL Export |
| UPL Export | Dynamic Foam 5 min (ml) | `quality_control_records` | `upl_exp_df_5` (→ `upl_exp_foam_5min_ml`) | Quality Control | FG — UPL Export |
| UPL Export | Wet Particle median (µm) | `quality_control_records` | `upl_exp_wps` (→ `upl_exp_wet_particle_um`) | Quality Control | FG — UPL Export |
| UPL Export | Alkalinity % | `quality_control_records` | `upl_exp_alk` (→ `upl_exp_alkalinity_pct`) | Quality Control | FG — UPL Export |
| UPL Export | Dispersibility | `quality_control_records` | `upl_exp_disp` (→ `upl_exp_dispersibility`) | Quality Control | FG — UPL Export |
| UPL OMRI | Particle >10µm % | `quality_control_records` | `upl_omri_ps_10` (→ `upl_omri_particle_gt10um_pct`) | Quality Control | FG — UPL OMRI |
| UPL OMRI | Particle >6µm % | `quality_control_records` | `upl_omri_ps_6` (→ `upl_omri_particle_gt6um_pct`) | Quality Control | FG — UPL OMRI |
| UPL OMRI | Particle >1µm % | `quality_control_records` | `upl_omri_ps_1` (→ `upl_omri_particle_gt1um_pct`) | Quality Control | FG — UPL OMRI |
| UPL OMRI | **Dry Sieve 500µm %** | `quality_control_records` | `upl_omri_ds_500` (→ `upl_omri_dry_sieve_500um_pct`) | Quality Control | FG — UPL OMRI |
| UPL OMRI | **Dry Sieve 106µm %** | `quality_control_records` | `upl_omri_ds_106` (→ `upl_omri_dry_sieve_106um_pct`) | Quality Control | FG — UPL OMRI |
| UPL OMRI | Dispersion self | `quality_control_records` | `upl_omri_disp_self` (→ `upl_omri_disp_self`) | Quality Control | FG — UPL OMRI |
| UPL OMRI | Dispersion 1 h | `quality_control_records` | `upl_omri_disp_1h` (→ `upl_omri_disp_1h`) | Quality Control | FG — UPL OMRI |
| UPL OMRI | Dispersion 24 h | `quality_control_records` | `upl_omri_disp_24h` (→ `upl_omri_disp_24h`) | Quality Control | FG — UPL OMRI |
| UPL OMRI | Wet Sieve 160µm % | `quality_control_records` | `upl_omri_ws_160` (→ `upl_omri_wet_sieve_160um_pct`) | Quality Control | FG — UPL OMRI |
| UPL OMRI | Wet Sieve 25µm % | `quality_control_records` | `upl_omri_ws_25` (→ `upl_omri_wet_sieve_25um_pct`) | Quality Control | FG — UPL OMRI |

**Live FG feed (`qc_activity_draft`) — optional secondary destination (Production/Activity mirror):**

| UI section | UI field | Supabase table | Supabase column | target spreadsheet | destination tab |
|---|---|---|---|---|---|
| FG live | Dryer | `qc_activity_draft` | `dryer` | Quality Control | FG Live Feed |
| FG live | Date | `qc_activity_draft` | `log_date` | Quality Control | FG Live Feed |
| FG live | Grade | `qc_activity_draft` | `grade` | Quality Control | FG Live Feed |
| FG live | Product | `qc_activity_draft` | `product` | Quality Control | FG Live Feed |
| FG live | Batch No. | `qc_activity_draft` | `batch_no` | Quality Control | FG Live Feed |
| FG live | Moisture % | `qc_activity_draft` | `moisture_pct` | Quality Control | FG Live Feed |
| FG live | Suspensibility % | `qc_activity_draft` | `suspensibility_pct` | Quality Control | FG Live Feed |
| FG live | Wet sieve records [{result,status,time,targetLabel}] | `qc_activity_draft` | `wet_sieve_log` (jsonb) | Quality Control | FG Live Feed |
| FG live | Dry sieve records [{result,status,time,targetLabel}] | `qc_activity_draft` | `dry_sieve_log` (jsonb) | Quality Control | FG Live Feed |
| FG live | Tested By | `qc_activity_draft` | `tested_by` | Quality Control | FG Live Feed |

### 4.5 Calculated / not-stored fields — safest sync approach

- **QC formula results** (`fg_sulphur`, `fg_susp`, `ip_*_calc`, `sulphurPowder_purity`,
  `sulphurPowder_meshSize`, `fg_bulk`, `fg_wetSieve`, `fg_drySieve`, etc.): the DB stores
  the **already-computed result** (browser `collectReportValues()`). **Sync the stored
  value as-is. Never recompute in Apps Script** — the client is the single source of the
  rounding/units (`qualityUtils.js` uses `toFixed(2)` etc.).
- **UPL OMRI dry-sieve status (and all UPL Pass/Fail):** status is computed by the
  browser `evaluate()` against `uplData.js` rules and is **not stored** in
  `quality_control_records`. Safest approach: sync only the **raw measured value**
  (e.g. `upl_omri_ds_500`, `upl_omri_ds_106`) that the DB does hold; do **not** try to
  reproduce PASS/FAIL in Apps Script (it would duplicate thresholds that live only in
  client JS and could drift). If a status column is genuinely required downstream, the
  correct fix is upstream (persist the computed status into `values` on save) — a code
  change outside this read-only step, flagged in §6, not an Apps-Script recalculation.
- **Per-recorded-entry sieve status** (`qc_activity_draft.wet_sieve_log[].status` /
  `dry_sieve_log[].status`): this status string **is** persisted (computed at Record
  time). If that feed is synced, carry the stored `status` string verbatim.
- **Dryer `timestamp`** per hour: display-only en-IN string; sync as text, do not parse
  for ordering. Use `last_saved_at` / `created_at` for real time ordering.

---

## 5. `sms-hook` Edge Function — purpose & non-conflict

File: `supabase/functions/sms-hook/index.ts` (Deno, `Deno.serve`).

Purpose: it is a **Supabase Auth hook** that delivers login **OTP codes over WhatsApp**
via the Interakt API. It (1) verifies the `standardwebhooks` signature using
`SMS_HOOK_SECRET_key`, (2) extracts phone + OTP from the Auth payload, (3) allows only
registered active users (`app_users` lookup with the service-role client), (4) sends the
OTP template through Interakt, and (5) logs the attempt to `otp_notification_log`.

**No conflict with a new sync function:** it only touches `app_users` (read) and
`otp_notification_log` (insert) — never `dryer_logs`, `dryer_hourly_draft`,
`quality_control_records`, or `qc_activity_draft`. It is invoked by the Auth
send-SMS hook, not by database changes. A new Google-Sheets sync function/webhook can be
added as a **separate** function (e.g. `supabase/functions/sheets-sync/`) and a separate
DB webhook/outbox without touching `sms-hook`. The two share no table, trigger, or route.

---

## 6. Incompatibilities & gaps vs the proposed architecture

Proposed architecture: Supabase → DB Webhook (or dedicated change/outbox table) →
Google Apps Script Web App → Google Sheets, preferring a durable field-level
change-history outbox. Findings:

1. **No RM / IP server-side data exists (biggest gap).** The QC Raw Materials and
   In-Process tabs **never write to Supabase** — only Finished Goods does
   (`handlePrint` guarded to `activeTab==='fg'`). The `qc_raw_materials` /
   `qc_in_process` views exist but will be empty in practice. A one-way sync of "all
   three QC sections" is therefore **impossible for RM and IP until a finalize/save path
   is added** for those tabs (a client + possibly schema change, outside this read-only
   step). This must be resolved before RM/IP can appear in Sheets. **Flagged, not fixed.**

2. **No outbox / change-history table and no triggers exist yet.** Nothing in migrations
   captures field-level changes with per-field timestamps. The durable field-level
   change-history the task prefers must be **built from scratch** (new numbered migration
   ≥ 021; do not renumber 001–020). This is additive and compatible — not a blocker.

3. **`pg_net` / `http` not confirmed enabled.** No migration references `pg_net`,
   `http`, `supabase_functions.http_request`, or `vault`. A DB-trigger-driven outbound
   webhook needs one of these (or Supabase's dashboard "Database Webhooks", which itself
   uses `pg_net`). Plan to enable the extension explicitly, or use an outbox table that
   the Apps Script / a scheduled function **polls** (polling avoids the extension
   dependency entirely and is the more robust default here).

4. **FG permanent save is append-only INSERT; dryer final save too.** Each FG
   Print/Download and each "Save Log Sheet" is a fresh INSERT (no update/no natural key),
   so the same logical report can produce multiple rows (re-prints, both dryers). A
   field-level change-history/outbox keyed to a stable identity will need a chosen key
   (e.g. `quality_control_records.id`, or `(tab,date,dryer,grade,batch_no)`), because the
   base rows have no unique business key. Not a blocker, but a design decision for the
   outbox step.

5. **`dryer_logs` has no `authenticated` RLS policy** (only `anon`). The current app
   saves the final log sheet while logged in (role `authenticated`). This is a latent bug
   unrelated to Sheets (the insert would be rejected for authenticated users under
   enforced RLS); it does **not** block the sync design but is worth noting since a new
   outbox trigger/webhook on `dryer_logs` runs in whatever role performs the insert. **Do
   not change it in a read-only step** — flagged for the implementer.

6. **JSONB-only QC storage.** `quality_control_records.values` is a single jsonb blob, so
   the sync must read either the §1.6 views (recommended — stable named columns) or jsonb
   keys directly. The field map in §4 lists both the jsonb key and the view column for
   every field. Fully compatible; just a note on *where* the sync reads from.

7. **Values stored as text in Dryer tables.** `dryer_logs.log_rows` and
   `dryer_hourly_draft.values` hold strings (even numeric readings). Sync should write
   them to Sheets as-is to preserve exactly what the operator entered; do not coerce
   types in Apps Script.

**No incompatibility blocks the FG path** (the one path that already persists). The
outbox + webhook/polling + Apps Script approach is viable for Dryer (`dryer_logs` +
`dryer_hourly_draft`) and QC Finished Goods (`quality_control_records` tab='fg' +
`qc_activity_draft`) today. RM and IP require an upstream save path first (finding #1).
