# Implementation Plan — Supabase → Google Sheets One-Way Sync

Derived from the APPROVED design `.agents/tasks/gsheets-design.md` (final after 3 review
iterations; §15/§16/§17 record every resolved finding) and the field map
`.agents/tasks/gsheets-inspection-mapping.md`. This plan sequences the work; it does not
re-open the design. Every table/column/jsonb-key/tab name below is resolved from those two
docs and confirmed against the real source (`DryerSection.jsx`, `QualityCheck.jsx`,
migrations 003/006/018/020, `sms-hook/index.ts`).

## GLOBAL CONSTRAINT (carry forward into every step)

NO `git push`, NO PR, NO commit, NO branch, NO worktree. All work stays as LOCAL
UNCOMMITTED changes in the user's checkout. Do NOT start a dev server (it blocks). Work
directly in `c:\Users\tokek\Nashik JSCI\shakti-synergetics`. The coder commits nothing and
pushes nothing.

## Scope lock (design §12, inspection §6)

- Live v1 data paths: **Dryer** (`dryer_hourly_draft` + `dryer_logs`) and **QC Finished
  Goods** (`quality_control_records` `tab='fg'`).
- RM/IP sync infra (triggers routing `tab='rm'`/`'ip'`, the 4 RM/IP QC tabs) is BUILT but
  DORMANT — no server-side RM/IP rows are written today. Do NOT add the client finalize
  path (out of scope, flagged §12.A).
- `qc_activity_draft` is NOT synced in v1 (design §3.2 / §12.D). No trigger on it.
- No UPL Pass/Fail or UPL OMRI dry-sieve status recomputation in Apps Script — sync stored
  raw values only (inspection §4.5).
- No frontend change, no schema/RLS change to the four data tables, no UI timestamp
  badges/columns/icons. Triggers only OBSERVE.

## Apply order (hard dependency)

Files must be created in order; migrations must be APPLIED by the user in order:
`021` strictly before `022` (022's trigger bodies `insert into sheets_sync_outbox`).
Items are ordered so each leaves the repo in a buildable state (none touch `src/**`, so
`npm run build` stays green throughout).

---

## Implementation steps

- [ ] 1. Create the outbox table migration `021_sheets_sync_outbox.sql`.
      Create `sheets_sync_outbox` with EXACTLY these columns (design §2.1): `id` bigint
      GENERATED ALWAYS AS IDENTITY PRIMARY KEY; `event_id` text NOT NULL; `source_table`
      text NOT NULL; `source_pk` text NOT NULL; `record_kind` text NOT NULL; `event_type`
      text NOT NULL; `field_path` text; `hour` text; `old_value` text; `new_value` text;
      `change_class` text; `field_entry_ts` timestamptz; `field_update_ts` timestamptz;
      `record_ts` timestamptz; `payload` jsonb; `routing_label` text; `status` text NOT
      NULL DEFAULT `'pending'`; `retry_count` int NOT NULL DEFAULT 0; `last_error` text;
      `locked_at` timestamptz; `created_at` timestamptz NOT NULL DEFAULT now();
      `synced_at` timestamptz. Use `create table if not exists` — NEVER drop/recreate (the
      018/020 `drop … cascade` pattern is deliberately avoided; this table accumulates
      pending work). Add indexes with `create index if not exists`: UNIQUE on `(event_id)`
      (use `create unique index if not exists`), `(status, id)` for the FIFO pending scan,
      and the carry-forward lookup index on `(source_table, source_pk, field_path,
      change_class)`. RLS: `alter table … enable row level security` with **NO** anon and
      **NO** authenticated policy (deny-by-default to the browser; trigger functions are
      SECURITY DEFINER, the Edge Functions use the service-role key which bypasses RLS).
      Add a header comment stating the file's purpose and the no-drop rule.
      Files: `supabase/migrations/021_sheets_sync_outbox.sql`
      Verify: static only — SQL cannot be executed here (no CLI migration runner; see
      Verification §A). Self-check: every column named in design §2.1 is present; the three
      indexes exist with `if not exists`; `event_id` index is UNIQUE; RLS enabled with zero
      policies; no `drop`.

- [ ] 2. Create the trigger migration `022_sheets_sync_triggers.sql` — SECURITY DEFINER
      trigger functions following the §10 skeleton EXACTLY. Every function:
      `language plpgsql`, `security definer`, `set search_path = public, pg_temp`, an inner
      `begin … exception when others then raise warning 'sheets_sync trigger %: %',
      TG_TABLE_NAME, sqlerrm; end` block, and an UNCONDITIONAL `return NEW;` reached on BOTH
      the normal and the exception path. `source_pk` is ALWAYS `NEW.id::text`. All outbox
      inserts use `on conflict (event_id) do nothing`. Declare the three allow-list arrays
      as local constants (design §3.2.0). This is ONE item (three functions + their
      triggers) because they share the skeleton and allow-lists.
      - **(a) `dryer_hourly_draft` — AFTER INSERT OR UPDATE.** `record_kind='dryer'`,
        `event_type='field_change'`, set outbox `hour := NEW.hour`, `source_pk :=
        NEW.id::text`, `record_ts := NEW.updated_at`. Loop the **Dryer allow-list**:
        `temp_inlet, temp_outlet, temp_actual, temp_fbd1, temp_fbd2, temp_chamber,
        atomizer_freq, feed_fc, pressure, pt_temp, batch_no, bags_per_hr, bag_size_wt,
        kg_per_hr, colour, id_frequency, remarks` (EXCLUDE `timestamp` and `saved`). For
        each key `k`: `v_new := nullif(trim(NEW.values->>k),'')`; on INSERT emit `entry`
        when `v_new is not null`; on UPDATE compare `v_old := nullif(trim(OLD.values->>k),
        '')` vs `v_new` → `v_old is null and v_new is not null` = `entry`; `v_old is not
        null and v_new is not null and v_new <> v_old` = `update` (set `field_update_ts =
        now()`, `field_entry_ts` via the §3.2 carry-forward select); else no event.
        `field_path := 'values.'||k`. `field_entry_ts = now()` on entry.
      - **(b) `dryer_logs` — AFTER INSERT.** Emit exactly ONE `current_snapshot`
        (`record_kind='dryer'`, `event_type='current_snapshot'`, `field_path` NULL,
        `source_pk := NEW.id::text`, `record_ts := NEW.created_at`). Build `payload` with
        two keys: `payload.meta` = `{date, shift, dryer_type, id_blower_dp, id_blower_mr,
        fd_blower_dp, fd_blower_mr, chamber_dp, chamber_mr, fbd_pct_dp, fbd_pct_mr,
        batch_no, calibration_due, calibration_sensors, total_production, incharge,
        operator, final_submission_ts}` where `final_submission_ts := NEW.created_at`
        (its OWN key, never reusing `record_ts`); `payload.hours` = `NEW.log_rows`
        (the 24-element jsonb array, each row keyed per inspection §1.2). Do NOT re-emit
        per-field events for `log_rows` (history comes from `dryer_hourly_draft`).
      - **(c) `quality_control_records` — AFTER INSERT.** `record_kind` from `NEW.tab`
        (`'rm'→'qc_rm'`, `'ip'→'qc_ip'`, `'fg'→'qc_fg'`), `source_pk := NEW.id::text`,
        `record_ts := NEW.created_at`. Run the NULL-safe previous-same-identity select
        (design §3.2 QC body): `select … into v_prev from quality_control_records q where
        q.tab = NEW.tab and q.id <> NEW.id and coalesce(q.values->>'dryer','') =
        coalesce(NEW.values->>'dryer','') and coalesce(q.values->>'batch_no','') =
        coalesce(NEW.values->>'batch_no','') and coalesce(q.values->>'date', q.date::text,
        '') = coalesce(NEW.values->>'date', NEW.date::text, '') order by q.created_at desc
        limit 1`. Loop ONLY the per-kind allow-list (§3.2.0):
        - `qc_fg`: `fg_sulphur, fg_susp, fg_moisture, fg_bulk, fg_wetSieve, fg_drySieve,
          fg_ph, fg_wettability, fg_foam_start, fg_foam_1min, upl_exp_ps_10, upl_exp_ps_6,
          upl_exp_ps_1, upl_exp_ws_160, upl_exp_ws_25, upl_exp_df_0, upl_exp_df_1,
          upl_exp_df_2, upl_exp_df_5, upl_exp_wps, upl_exp_alk, upl_exp_disp,
          upl_omri_ps_10, upl_omri_ps_6, upl_omri_ps_1, upl_omri_ds_500, upl_omri_ds_106,
          upl_omri_disp_self, upl_omri_disp_1h, upl_omri_disp_24h, upl_omri_ws_160,
          upl_omri_ws_25`.
        - `qc_rm`: `sulphurPowder_purity, sulphurPowder_meshSize, ligno_ph,
          ligno_solubility, ligno_moisture, clay_ph, clay_sed10, clay_sed30, clay_moisture,
          dn_ph, dn_solubility, dn_moisture, dn_solid, coal_moisture, mm_density,
          mm_diameter, mm_finish`.
        - `qc_ip`: `ip_moisture_calc, ip_sulphur_calc, ip_susp_calc, ip_wetsieve_calc,
          ip_mill_rows` (`ip_mill_rows` diffed as a whole-value jsonb field — one event on
          any change; §3.2.0 / §17 NIT#5 note).
        Per key: `v_new := nullif(trim(NEW.values->>k),'')`, `v_old :=
        nullif(trim(coalesce(v_prev.values->>k,'')),'')`; `entry` on first non-empty,
        `update` on changed non-empty (carry-forward `field_entry_ts` via §3.2, expected
        NULL for QC per §17 NIT#4 — correct, not a bug). `field_path := 'values.'||k`.
        NEVER iterate meta/identity keys (`date, tested_by, shift, batch_no, time, brand,
        product, grade, dryer`). Then emit exactly ONE `current_snapshot` whose `payload`
        carries ALL field-map keys for the record kind PLUS the meta/identity keys PLUS
        `final_submission_ts := NEW.created_at`.
      - **event_id construction (design §4):** field_change =
        `md5(source_table||'|'||source_pk||'|'||field_path||'|'||change_class||'|'||
        coalesce(old_value,'∅')||'|'||coalesce(new_value,'∅')||'|'||extract(epoch from
        record_ts))`. snapshot = `md5(source_table||'|'||source_pk||'|'||'snapshot')`.
        NO `now()` and NO `field_entry_ts`/`field_update_ts` in either hash.
      - **`routing_label`:** set a human-readable string per event; it is NEVER read by
        Apps Script (routing is `record_kind`+`event_type` only).
      - Guard with `create or replace function …` and `drop trigger if exists …; create
        trigger …`. Do NOT create a trigger on `qc_activity_draft`. Do NOT touch the four
        data tables' schema or RLS. Comment the file; state the "021 before 022" rule.
      Files: `supabase/migrations/022_sheets_sync_triggers.sql`
      Verify: static only (see §A). Self-checks: every `field_path`/`payload`/allow-list
      key exists in the source shapes above; every function returns NEW on both paths;
      no `now()` in any `event_id`; `on conflict (event_id) do nothing` on every insert;
      `set search_path = public, pg_temp` on every function; `source_pk` always
      `NEW.id::text`; `record_kind`×`event_type` covers all 8 routing combinations
      (dryer/qc_rm/qc_ip/qc_fg × current_snapshot/field_change — dryer emits snapshot from
      `dryer_logs` and field_change from `dryer_hourly_draft`; QC emits both from
      `quality_control_records`).

- [ ] 3. Create the pull Edge Function `sheets-sync-pull/index.ts` (Deno). Reuse
      `sms-hook`'s STRUCTURE: the `env()` trimming helper, `Deno.serve`, service-role
      `createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)`. Return CONVENTIONAL HTTP
      codes (200/401/500) — NOT the Auth-hook 200-wrapped error body. Auth: read header
      `x-sheets-sync-secret`, constant-time compare to `SHEETS_SYNC_SECRET`; mismatch →
      401. Fail-closed 500 if `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY`/`SHEETS_SYNC_SECRET`
      missing. Parse `?limit=` → int clamped 1..500, default 100 (invalid → default).
      Serve a FIFO batch via a SINGLE `update … returning`: select up to `limit` rows where
      `status='pending' OR (status='in_progress' AND locked_at < now() - interval '10
      minutes')` ordered by `id`, set `status='in_progress', locked_at=now()`, return the
      updated rows as JSON (so concurrent polls can't double-serve; stale 10-min locks are
      reclaimed). Log errors with `console.error` WITHOUT the secret value.
      Files: `supabase/functions/sheets-sync-pull/index.ts`
      Verify: static only — Edge Functions cannot be deployed/run here (§A). Self-checks:
      auth check present; conventional status codes; limit clamp; single locking update;
      no secret in any log line.

- [ ] 4. Create the ack Edge Function `sheets-sync-ack/index.ts` (Deno), same
      structure/auth as item 3 (`env()`, `Deno.serve`, service-role client, same
      `x-sheets-sync-secret` constant-time check → 401, same fail-closed config check).
      Accept POST JSON `{ done: [event_id…], failed: [{event_id, error}…] }` (design
      §10.1): validate each `event_id` is a non-empty string; `done` → `status='done',
      synced_at=now()`; `failed` → `retry_count = retry_count + 1`, `last_error = error`
      truncated to 1000 chars, `status='pending'` if `retry_count < 5` else `'failed'`.
      Unknown `event_id`s ignored (double-ack harmless). Conventional 200/401/500. No
      secret in logs.
      Files: `supabase/functions/sheets-sync-ack/index.ts`
      Verify: static only (§A). Self-checks: auth present; input validation per §10.1;
      retry transition exactly `<5 → pending, ≥5 → failed`; `last_error` truncated to 1000;
      no secret in logs.

- [ ] 5. Create the Apps Script worker `Code.gs`. Time-driven trigger → pull → route →
      write → ack. Read ALL secrets/URLs/IDs from `PropertiesService` Script Properties
      (`SHEETS_SYNC_SECRET`, `PULL_URL`, `ACK_URL`, `SPREADSHEET_ID_DRYER`,
      `SPREADSHEET_ID_QC`); fail-closed (abort tick, log, no partial writes) if any
      required property is missing. Never hardcode secrets. Send `x-sheets-sync-secret`
      from Script Properties on both calls (`UrlFetchApp`).
      - **Routing (design §5.1) by `record_kind`+`event_type` ONLY — NEVER `routing_label`:**
        - `dryer`+`current_snapshot` → spreadsheet `SPREADSHEET_ID_DRYER`: write `payload.meta`
          to tab **"Current Records"** (upsert key `(date, dryer_type)`, meta/blower/footer
          only) AND expand `payload.hours[]` into 24 rows on tab **"Hourly Readings"**
          (upsert key `(date, dryer_type, hour)`).
        - `dryer`+`field_change` → `SPREADSHEET_ID_DRYER` tab **"Field Change History"**
          (append-only).
        - `qc_rm`+`current_snapshot`/`field_change` → `SPREADSHEET_ID_QC` tabs
          **"Raw Material – Current Records"** / **"Raw Material – Field Change History"**.
        - `qc_ip`+… → **"In-Process – Current Records"** / **"In-Process – Field Change
          History"**.
        - `qc_fg`+… → **"Finished Goods – Current Records"** / **"Finished Goods – Field
          Change History"**.
        Sections NEVER mixed in one current-records tab.
      - **Current-Records UPSERT by LOGICAL BUSINESS key (design §5.2):** FG `(date, dryer,
        batch_no, grade)`; RM/IP `(date, tested_by)`; dryer `(date, dryer_type)`. Each
        component coalesced to `''`; require exact tuple match to overwrite, else append.
        If the whole tuple is empty, fall back to `source_pk` as the key cell.
      - **Second-layer dedup:** a hidden `_SyncState` sheet keyed on `event_id`; skip rows
        already recorded, record `event_id` after a successful write. Snapshot replays are
        additionally safe because the current-row upsert is idempotent (§6.5).
      - **Per-row try/catch:** a row that throws is collected into the ack `failed[]` with
        its error, NEVER fatal to the batch; successes go to `done[]`. POST both to ACK_URL.
      - **Timestamps:** render `field_entry_ts`/`field_update_ts`/`record_ts`/`synced_at`/
        `payload.final_submission_ts` in readable local time; write Dryer field values as
        text exactly as stored (no type coercion); do NOT recompute any QC result or UPL
        status.
      Files: `supabase/google_sheets/apps-script/Code.gs`
      Verify: static only — Apps Script runs only in Google's runtime (§A). Self-checks:
      routing reads `record_kind`+`event_type` only (grep that `routing_label` is never
      branched on); all 8 combinations map to a concrete spreadsheet+tab; upsert keys match
      §5.2; `_SyncState` dedup present; per-row try/catch; no hardcoded secret; properties
      fail-closed.

- [ ] 6. Create the Apps Script manifest `appsscript.json`: V8 runtime
      (`"runtimeVersion": "V8"`), timezone, and the OAuth scopes needed for `SpreadsheetApp`
      and `UrlFetchApp` (spreadsheets + external_request). The time-driven trigger is
      installed from the Apps Script UI (documented in the README); the manifest declares
      runtime + scopes.
      Files: `supabase/google_sheets/apps-script/appsscript.json`
      Verify: static only (§A). Self-check: valid JSON; V8; SpreadsheetApp + UrlFetchApp
      scopes present.

- [ ] 7. Create the deploy README `supabase/google_sheets/README.md`: Apps Script deploy
      steps (paste or `clasp push`, deploy as Web App, install the time-driven trigger),
      the Script-Property + Edge-Function-secret checklist, and the manual-vs-CLI split
      (design §9): migrations 021 then 022 run BY HAND in the Supabase SQL Editor in that
      exact order; Edge Functions via `supabase functions deploy sheets-sync-pull` /
      `… sheets-sync-ack` + `supabase secrets set …`; Apps Script pasted/clasp-pushed and
      deployed as a Web App. Include a config TEMPLATE with PLACEHOLDERS ONLY (no real
      secrets) listing where each value lives and whether a redeploy/restart is needed:
      Script Properties `SPREADSHEET_ID_DRYER`, `SPREADSHEET_ID_QC`, `SHEETS_SYNC_SECRET`,
      `PULL_URL`, `ACK_URL`; Edge-Function secrets `SUPABASE_URL`,
      `SUPABASE_SERVICE_ROLE_KEY`, `SHEETS_SYNC_SECRET`. Restate the global
      no-push/no-commit constraint.
      Files: `supabase/google_sheets/README.md`
      Verify: static only (§A). Self-check: no real secret values; apply order 021→022
      stated; every secret location + redeploy note present.

- [ ] 8. Create the beginner setup guide `GOOGLE_SHEETS_SETUP_GUIDE.md` at the REPO ROOT:
      complete, non-technical, step-by-step — create the two spreadsheets and their tabs
      (exact tab names from §5), get the two spreadsheet IDs, generate a shared secret, run
      migrations 021 then 022 in the Supabase SQL Editor, deploy both Edge Functions and set
      their secrets, paste/deploy the Apps Script Web App, set its Script Properties, install
      the time-driven trigger, and verify end-to-end with one Dryer per-hour Save, one Save
      Log Sheet, and one FG Print/Download. Restate the no-push/no-commit constraint.
      Files: `GOOGLE_SHEETS_SETUP_GUIDE.md`
      Verify: static only (§A). Self-check: tab names match §5 exactly; migration order
      021→022; all five Script Properties + three Edge secrets covered.

---

## Verification

### A. What CAN and CANNOT be executed here

- **CAN run (frontend gate):** `npm run build` from the repo root. v1 adds NO frontend
  changes, so the build must stay green. CONFIRMED during planning:
  `npm run build` → `vite v6.4.3`, `✓ 107 modules transformed`, `✓ built in ~5s`,
  exit code 0 (clean). The coder must re-run it after creating the files and report the
  actual tail; because none of the 8 files live under `src/**`, the output must be
  identical. If it ever fails, confirm the failure is pre-existing and unrelated to these
  files (none import into the bundle).
- **`npm run lint`:** there is **no `lint` script** in `package.json` (scripts are only
  `dev`, `build`, `preview`), so `npm run lint` is not a defined command in this project.
  An `eslint.config.js` exists but is not wired to an npm script; a direct `npx eslint .`
  did not return cleanly in this environment (it hung past the timeout). The authoritative
  frontend gate for this task is therefore `npm run build` (clean, above). The coder should
  report this fact plainly rather than invent a lint step; no `src/**` files change, so
  lint status cannot regress.
- **CANNOT run here:** the SQL migrations (no CLI migration runner — migrations are
  hand-run in the Supabase SQL Editor, inspection §0/§9), the Deno Edge Functions (require
  `supabase functions deploy` + a live project), and the Apps Script (runs only in Google's
  runtime). These are verified by STATIC consistency checks (the per-item self-checks
  above), not execution.

### B. Static consistency checks the coder and reviewer MUST apply

1. Every column referenced by 022 (functions, `payload` keys, allow-list keys) exists in
   021's table or in the real source shapes (`dryer_logs`/`dryer_hourly_draft.values`/
   `quality_control_records.values` per inspection §1.1–§1.6, §4).
2. Every trigger function returns `NEW` on BOTH the normal and the `exception when others`
   path (the save can never be rolled back by sync).
3. No `event_id` hash contains `now()` or `field_entry_ts`/`field_update_ts` (field_change
   uses `record_ts` epoch; snapshot uses `source_pk`+`'snapshot'`).
4. Every outbox insert has `on conflict (event_id) do nothing`.
5. Every SECURITY DEFINER function pins `set search_path = public, pg_temp`.
6. `source_pk` is always written and compared as `NEW.id::text` (no `uuid = text`).
7. Routing covers all 8 `record_kind`×`event_type` destinations and uses only
   `record_kind`+`event_type` (never `routing_label`); sections never mixed.
8. Both Edge Functions perform the `x-sheets-sync-secret` auth check and leak no secret in
   logs; return conventional 200/401/500.
9. No `src/**` file, no data-table schema/RLS, and no `qc_activity_draft` trigger is
   touched. No UI timestamp badge/column/icon added.

### C. Save-handler trace (confirms triggers fire on exactly the right writes, change nothing)

Confirmed against source during planning:

- **`DryerSection.jsx` `saveRow(i)`** (per-hour 💾): `supabase.from('dryer_hourly_draft')
  .upsert({…values…}, { onConflict: 'dryer_type,log_date,hour' })` →
  the AFTER INSERT/UPDATE trigger (item 2a) fires, diffs `values`, emits field_change
  events. Payload, UPSERT key, `saved`-strip, and display `timestamp` are unchanged.
- **`DryerSection.jsx` `handleSubmit(e)`** (Save Log Sheet): `supabase.from('dryer_logs')
  .insert([{ … chamber_dp: form.ifbd_dp, chamber_mr: form.ifbd_mr, …,
  log_rows: form.rows }])` → the AFTER INSERT trigger (item 2b) fires, emits one
  current_snapshot. The `ifbd_dp/ifbd_mr → chamber_dp/chamber_mr` remap is honored by the
  trigger reading the DB column names. Insert shape unchanged.
- **`QualityCheck.jsx` `handlePrint()`** (FG only, Print/Download): guarded
  `if (activeTab !== 'fg') { doPrint(); return }`; then `supabase.from(
  'quality_control_records').insert([row])` with `row.tab='fg'` and `row.values = {
  …captured, date, shift:null, batch_no, time, brand, product, grade, dryer }` → the AFTER
  INSERT trigger (item 2c) fires, derives `record_kind` from `tab`, allow-list-diffs vs the
  previous same-identity row, emits field_change events + one current_snapshot. The
  in-flight/double-submit guards, the `return`-before-`doPrint()` on DB error, and the
  `qc_activity_draft` live push are all unchanged (no trigger on `qc_activity_draft`).

Triggers are AFTER + SECURITY DEFINER + exception-wrapped, so they only OBSERVE: no change
to payloads, finalize/draft semantics, auth/roles/RLS, calculations, or any UI.

### D. Manual steps the user must still perform (ordered)

1. **Supabase SQL Editor:** paste and run `021_sheets_sync_outbox.sql`, then (strictly
   after) `022_sheets_sync_triggers.sql`.
2. **Google Sheets:** create the two spreadsheets — "Dryer Operator Records" (tabs
   "Current Records", "Hourly Readings", "Field Change History") and "Quality Control
   Records" (tabs "Raw Material – Current Records", "Raw Material – Field Change History",
   "In-Process – Current Records", "In-Process – Field Change History", "Finished Goods –
   Current Records", "Finished Goods – Field Change History"); copy each spreadsheet ID.
3. **Generate a shared secret** (`SHEETS_SYNC_SECRET`).
4. **Supabase Edge Functions:** `supabase functions deploy sheets-sync-pull` and
   `supabase functions deploy sheets-sync-ack`; set secrets `SUPABASE_URL`,
   `SUPABASE_SERVICE_ROLE_KEY`, `SHEETS_SYNC_SECRET` via `supabase secrets set …`; note the
   two function URLs.
5. **Apps Script:** create a project, paste `Code.gs` + `appsscript.json` (or `clasp
   push`), set Script Properties `SHEETS_SYNC_SECRET`, `PULL_URL`, `ACK_URL`,
   `SPREADSHEET_ID_DRYER`, `SPREADSHEET_ID_QC`, deploy as a Web App, install a time-driven
   trigger.
6. **Smoke test:** one Dryer per-hour Save, one Save Log Sheet, one FG Print/Download; then
   confirm the Current Records upsert (no duplicate), the Hourly Readings 24 rows, and the
   Field Change History append in both spreadsheets.

(The full beginner walkthrough lives in `GOOGLE_SHEETS_SETUP_GUIDE.md`; the config template
and secret checklist in `supabase/google_sheets/README.md`.)

### E. Flagged predecessors / out-of-scope (design §12 — do NOT implement)

- **A.** RM/IP have no server-side save; their sync infra is built but dormant until a
  client finalize path is added in `QualityCheck.jsx` (out of scope).
- **B.** UPL Pass/Fail + UPL OMRI dry-sieve status are not stored; sync raw values only, do
  not recompute (out of scope).
- **C.** `dryer_logs` has no `authenticated` RLS policy (latent, unrelated; SECURITY
  DEFINER trigger is unaffected; do not change).
- **D.** `qc_activity_draft` live feed intentionally not synced in v1.
