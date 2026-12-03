# COA Module — Read-Only Design Audit & Plan

**Repo:** `c:\Users\tokek\Nashik JSCI\shakti-synergetics` (Vite 6 + React 18 JSX, Supabase backend, Google Sheets one-way sync).
**Scope of this document:** READ-ONLY investigation. No code, schema, or data was modified. This is a design plan only; it recommends a structure grounded strictly in the schema and frontend that was actually read.

---

## 1. Summary answer (read this first)

The codebase already contains, in production use, every building block the COA module's hardest requirements need. The design below reuses them rather than inventing new mechanisms:

- **Authoritative QC/FG source records** live in one table, `quality_control_records` (migration `006_quality_control_records.sql`), as `tab='fg'` rows whose business data is a single `values jsonb` blob. The business identity of an FG batch is the **five-part key** `date | batch_no | product | grade | dryer`, enforced by a generated column + partial unique index in `041_qc_fg_submission_idempotency.sql`.
- **Optimistic concurrency + cross-device shared draft** is already implemented end-to-end for Finished Goods in `040_fg_shared_draft.sql` (table `fg_shared_draft`) and its frontend driver in `src/components/QualityCheck/QualityCheck.jsx`. It has exactly the `revision` version-checked update, re-pull-and-merge-on-conflict, `finalized` lock, and `is_qc_user()` RLS gate the COA spec's §2/§6/§7 demand. **The COA draft table should be a near-clone of `fg_shared_draft`.**
- **Idempotency / duplicate-prevention** is already solved two ways: a DB-level partial unique index (`041`) and a frontend `lastSavedSig` guard in `QualityCheck.jsx`. The COA save/finalize path should reuse both patterns.
- **Templates for the 15 parties are already code config**, keyed by a "grade" string, in `src/data/uplData.js` and `src/data/qualityData.js`. **11 of the 15 required parties already exist** as grade options. COA should store its per-party config the same way (code config, not DB).
- **PDF/print today = `window.print()`** over an HTML string injected into a `#print-area` div (`printReport()` in `QualityCheck.jsx`, line ~523). There is **no PDF library** in `package.json`. "Download a PDF" currently means the browser's print-to-PDF. For the COA's wide multi-batch landscape layout this is adequate and keeps preview==PDF trivially true (same HTML), but a dedicated library is an option discussed in §12.7.
- **The COA sub-section sits beside Finished Goods inside the Grade/section switch of `QualityCheck.jsx`.** QC has no `SubTabs` wiring today; its three sections (`rm`/`ip`/`fg`) are switched by an internal `activeTab` state (line ~623). COA is a fourth peer, `activeTab === 'coa'`.

Two gaps worth flagging up front:
1. **No automated test framework exists** (`package.json` has no test runner; the only test file is `src/components/dryerHistory.test.mjs`, run via `node --test`). The 14-test plan in §12.9 must therefore either stand up Vitest or follow the existing `node:test` `.mjs` convention. I recommend adding **Vitest** (§12.9).
2. **Four of the 15 parties have no existing template or grade option:** FARMALINX, HAYCHEM, McDONALD, PRATASHA. Their heading/material/parameter/spec details come only from the reference images and are **not present in the repo**; those values are unknown from code and must be transcribed from the images during implementation (flagged, not invented).

---

## 2. Evidence — authoritative QC & Finished Goods schema

### 2.1 `quality_control_records` — the authoritative source record (migration `006_quality_control_records.sql`)

```
quality_control_records (
  id          uuid pk default gen_random_uuid(),
  created_at  timestamptz default now(),
  tab         text,        -- 'rm' | 'ip' | 'fg'
  date        date,
  tested_by   text,
  values      jsonb        -- ALL observation values keyed by parameter id
)
RLS: anon insert + anon select (policies "anon_insert_qc", "anon_select_qc")
```

This is **the authoritative FG/QC record**. There are no typed per-parameter columns — every lab value is a key inside `values jsonb`. The FG write path (`QualityCheck.jsx` `handlePrint`, ~line 2380) builds `row.values` with these authoritative keys:

- Identity: `date`, `batch_no`, `product`, `grade`, `dryer`, `time`, `end_time`, `brand`, `shift` (null; FG has no shift).
- Lab results: scraped from the live DOM by `collectReportValues()` so **saved == printed** (keys are the test/param ids defined in `qualityData.js`/`uplData.js`, e.g. `fg_moisture`, `fg_sulphur`, `upl_exp_ps_10`, …).
- Repeated readings: `fg_wetSieve_log`, `fg_drySieve_log`, `fg_moisture_log` (arrays of `{result,status,time,targetLabel,isoTime}`).
- Formula inputs: `fg_formula_inputs` (raw inputs so cards recompute on reopen).
- Per-field first-entry times: `__ts` (ISO), consumed by the Sheets trigger as `field_entry_ts`.

### 2.2 Authoritative business identity + duplicate guard (migration `041_qc_fg_submission_idempotency.sql`)

- Adds generated column `fg_submission_key text` = `date|batch_no|product|grade|dryer` (computed only `when tab='fg'`, else NULL).
- Adds partial unique index **`quality_control_records_fg_submission_key_uq`** on `(fg_submission_key) where tab='fg' and fg_submission_key is not null and coalesce(values->>'batch_no','') <> ''`.
- **This is the authoritative "one FG record per batch identity" rule.** Different grades of the same batch are intentionally distinct. Batch-less FG rows are intentionally outside the index.
- The frontend classifies Postgres `23505` on this exact constraint as "already submitted, no duplicate created" (handlePrint, ~line 2460) — not an error.

### 2.3 Authoritative batch identity fields (what uniquely identifies a batch)

Confirmed consistently across tables: **`log_date` (date) + `batch_no` + `product` + `grade` + `dryer`**.
- `qc_fg_sieve_readings` (`028`): `unique (log_date, batch_no, product, grade, dryer, test)`.
- `qc_fg_moisture_readings` (`038`): `unique (log_date, batch_no, product, grade, dryer)`.
- `qc_activity_draft` (`020`→`036`→`039`): `unique (dryer, log_date, grade, batch_no)`.
- `fg_shared_draft` (`040`): unique index on `(log_date, coalesce(batch_no,''), product, grade, dryer)`.
- `quality_control_records` authoritative key (`041`): `date|batch_no|product|grade|dryer`.

`dryer` ∈ {`ND1`,`ND2`}; `grade` ∈ {`normal`,`export`,`omri`,`colour`} and the named-party grade keys (see §6); `product` is the FG product id (e.g. `sulphur80wdg`).

### 2.4 Where ambiguity arises (spec §4)

`batch_no` alone is **not unique** — this is stated explicitly in `036` and `039`: the same batch number recurs on other days/dryers/grades. Migration `039`'s comment: a physical batch run is identified by `batch_no` **qualified by date + dryer + grade**. So a COA lookup by bare batch number can legitimately match multiple `quality_control_records` rows. **The COA batch picker must therefore disambiguate on product / grade / manufacturing date / dryer and never silently take the first row** (spec §4, condition). The disambiguation fields are exactly the identity fields above, all present in `values`.

### 2.5 Supporting live/draft tables (read, for completeness)

| Table | Migration | Purpose | Key | RLS |
|---|---|---|---|---|
| `qc_activity_draft` | 020/036/039/042 | Production→Activity live feed (transient, 24h view). Has `moisture_log`, `wet_sieve_log`, `dry_sieve_log` jsonb. | `(dryer,log_date,grade,batch_no)` | anon + authenticated insert/update/select; Realtime |
| `qc_fg_sieve_readings` | 028 | Live Wet/Dry sieve → Sheets outbox | `(log_date,batch_no,product,grade,dryer,test)` | anon + authenticated; SECURITY DEFINER trigger |
| `qc_fg_moisture_readings` | 038 | Live moisture → Sheets outbox | `(log_date,batch_no,product,grade,dryer)` | same |
| `fg_shared_draft` | 040 | **Cross-chemist FG draft w/ optimistic concurrency** | `(log_date,coalesce(batch_no,''),product,grade,dryer)` | authenticated QC users only (`is_qc_user()`); no anon |
| `batch_traceability` | 011 | Batch Operator trace records (jsonb `rows`); not a QC source | id | anon insert/select |
| `sheets_sync_outbox` | 021 | Durable one-way Sheets sync outbox | `event_id` unique | RLS deny-all to browser; service-role only |

`013_qc_views.sql` (18.7 KB, not fully quoted) defines QC reporting **views** over `quality_control_records`; it does not change the authoritative identity. `027_sheets_sync_requeue_qc_fg.sql` is a Sheets re-queue/routing helper for FG; it does not define new source-of-truth columns.

---

## 3. Evidence — reusable concurrency / idempotency conventions

### 3.1 Optimistic concurrency (the gold pattern — reuse verbatim for COA)

`fg_shared_draft` (`040`) + its driver in `QualityCheck.jsx` (`saveFgSharedDraft`, ~line 1432). Conventions:

- Column **`revision integer not null default 0`**. Every successful save does a **version-checked UPDATE**: `.update({payload, revision: baseRev+1, …}).eq(...identity...).eq('revision', baseRev).is('finalized', false)`.
- If the update returns no row (`!data`): stale revision or finalized → **re-pull the row, merge, surface conflicts** (`mergeFgPayload` returns `{merged, conflicts}`; conflicts block final save). This is exactly spec §2.10 (older delayed write must not clobber newer edit).
- **`finalized boolean`** flag: once submitted, draft cannot reopen as editable (spec §7 immutable-issued behavior at draft level).
- Insert starts at `revision:0`; concurrent insert hits the unique index → caller falls back to re-pull (no crash).
- A debounced autosave (~900 ms) plus a **15 s poll** keep devices in sync; `replica identity full` + realtime publication are enabled but polling is the primary path.
- `created_by`/`updated_by` preserve original author identity on resume.
- Visibility window: `fg_shared_draft_active` view hides rows older than 36h and all finalized rows (`security_invoker=true`).

### 3.2 Idempotency / duplicate prevention

- **DB:** partial unique index on the business key (`041`) — a retried finalize can never create a second authoritative record; the specific `23505` is caught and treated as success.
- **Frontend:** `lastSavedSig` ref (`QualityCheck.jsx` ~line 1201) = `JSON.stringify(row.values)`; a byte-identical immediate re-save is skipped (defence against double-click / repeated Save/Print). Set **before** the insert resolves so it never re-inserts.
- **Sheets outbox:** deterministic `event_id = md5(content-fingerprint)` with `on conflict (event_id) do nothing` (021/028/038/047) — replays dedup. No `now()` in the hash.

### 3.3 Edit-history pattern (for the audit-history requirement, spec §2.12)

`047_dryer_hourly_edit_history.sql` shows the house style for keeping old values for audit **without surfacing them** in the active view: per-field history arrays (`values.__hist`, `values.__events`) folded into the Sheets fingerprint/payload, while the active cell renders only the current value. COA should store audit history the same way (a `__hist`/`history` sub-object inside the draft/issued payload) so the active COA + PDF show only the current value.

### 3.4 localStorage draft convention (spec §2.9 — stale localStorage must not clobber DB)

`src/utils/useDraft.js`: versioned (`DRAFT_VERSION = 2`), debounced 600 ms, per-user key `draft:<uid>:<section>:<name>`, silent on quota/parse failure, auto-discards mismatched versions. **Critical nuance for the active COA:** for FG, localStorage holds only the *working* draft; the **server `fg_shared_draft` is the source of truth after load** — the restore effect *merges* server payload into local (`mergeFgPayload`) rather than letting localStorage win. COA must follow the same rule: localStorage is a convenience cache only; on load, the DB draft (highest revision) wins and localStorage is reconciled, never blindly applied over newer DB values.

---

## 4. Evidence — frontend QC structure & the COA insertion point

- **Section switching:** `QualityCheck.jsx` uses `const [activeTab, setActiveTab] = useDraft('draft:<uid>:qc:activeTab', 'rm')` (~line 623). The three sections are `rm` / `ip` / `fg`. There is **no `SubTabs.jsx` usage in QC** — `SubTabs.jsx` and `TopNav.jsx` are generic; `TopNav` drives the top-level nav in `App.jsx`, and QC renders its own inline section switcher. **COA is added as `activeTab === 'coa'`, a peer beside `fg`.** The section buttons/dropdowns to extend are inside `QualityCheck.jsx`'s render (the same region as the Grade dropdown at ~line 2845 and the tab change handler `handleTabChange` ~line 2010).
- **Nav/role gate:** `App.jsx` maps `Quality Control` → section key `quality`; visibility via `getAllowedTabs(user)` (admin / `sections` includes `quality` or `all`). The COA sub-section inherits this gate automatically because it lives inside `QualityCheck`.
- **Supabase client:** `src/supabaseClient.js` exports `supabase` (or `null`) and `supabaseReady`. Env keys: **`VITE_SUPABASE_URL`**, **`VITE_SUPABASE_ANON_KEY`** (names only; `.env` values not reproduced). There is **no service/data-access layer** — components call `supabase.from(...)` directly (e.g. `QualityCheck.jsx`, `DryerSection.jsx`, `ProductionActivity.jsx`). COA should follow the same direct-call convention, or optionally introduce a small `src/components/QualityCheck/coaService.js` for the COA-specific queries (consistent with how `useDraft.js` / `dryerHistory.js` factor helpers out).
- **Role info for role-gating (spec §5):** the logged-in `user` prop carries `{id, name, role, sections}` (loaded in `App.jsx` `loadProfile`). On the server, `is_qc_user()` (040) is the authority. Signatures/approvals/conformity edits should be gated on `user.role === 'admin'` (or a dedicated section) in the UI **and** mirrored by RLS; `tested_by` auto-fills from `user.name` (`userName` in QC).
- **Print/preview:** `printReport()` builds a full HTML report string (header, batch meta, spec/UPL tables scraped/formatted, footer, signatures) into `#print-area` then calls `window.print()`; `@page { size: A4 portrait }`. The UPL/party extra-parameter table is already rendered for `activeTab==='fg' && uplGrade` using `UPL_GRADES[grade]` / `TABLE_GRADES[grade]` rows. **The same HTML-string approach gives preview==PDF for free.**
- **Smaller components:** `SpecTable.jsx` (editable observation cells, `data-*` attrs for DOM scraping, dropdown vs numeric input, `evaluate()` Pass/Fail), `OverallResult.jsx` (`overallResult()` PASS/FAIL/Incomplete), `ResultBadge.jsx`, `FormulaCalculator.jsx` (computed cards). COA can reuse `SpecTable`/`ResultBadge`/`evaluate` for editable result cells.

---

## 5. Evidence — template/party config for the 15 parties

- Templates are **code config**, not DB. `src/data/uplData.js` (41 KB) exports per-grade row arrays (`UPL_GRADES.export`, `UPL_GRADES.omri`, `ADMA_EXTRA_PARAMS`, `TABLE_GRADES`, `ADMA_HIDDEN_CARDS`, `ADMA_CARD_NAME_OVERRIDES`, …). Row shape: `{ id, group, parameter, type, rule, specDisplay, unit }` with `type ∈ {number, complies, calc, droptest}` and `rule` consumed by `evaluate()`. `src/data/qualityData.js` (13 KB) holds `FINISHED_GOODS`, `RAW_MATERIALS`, `IN_PROCESS` definitions.
- **Grade dropdown currently has 12 options** (`QualityCheck.jsx` ~line 2866): `normal, export, omri, colour, sumitomo, hemani_v, lohiya, adama, biostadt, sanaca, villacrop, yellowstone, iffco`. `printReport`'s `gradeLabel` map (line ~360) adds the human labels.
- **Mapping the required 15 COA parties to existing config:**

| # | COA party (spec order) | Existing grade key | Config status |
|---|---|---|---|
| 1 | LOHIYA CHEMICAL LTD. | `lohiya` | exists (TABLE_GRADES/label) |
| 2 | SUMITOMO CHEMICAL INDIA | `sumitomo` | exists |
| 3 | FARMALINX | — | **MISSING — not in repo** |
| 4 | HAYCHEM | — | **MISSING — not in repo** |
| 5 | McDONALD | — | **MISSING — not in repo** |
| 6 | PRATASHA | — | **MISSING — not in repo** |
| 7 | SANACA DUBAI | `sanaca` | exists |
| 8 | VILLA CROP | `villacrop` | exists |
| 9 | YELLOWSTONE | `yellowstone` | exists |
| 10 | UPL EXPORT | `export` | exists (`UPL_GRADES.export`) |
| 11 | UPL OMRI | `omri` | exists (`UPL_GRADES.omri`) — **distinct from Export** |
| 12 | ADAMA INDIA P LTD. | `adama` | exists; **multi-batch/extra-param layout** (`ADMA_EXTRA_PARAMS`, drop-test) |
| 13 | BIOSTADT INDIA LTD. | `biostadt` | exists |
| 14 | IFFCO | `iffco` | exists |
| 15 | HEMANI INDUSTRIES UNIT- V | `hemani_v` | exists |

  **11/15 parties already have parameter config.** The 4 missing parties (FARMALINX, HAYCHEM, McDONALD, PRATASHA) must be added as new config entries; their headings/material names/parameters/specs are **only in the reference images** and are **unknown from the codebase** — transcribe from images, do not invent.
- UPL EXPORT vs UPL OMRI already differ (`UPL_GRADES.export` vs `UPL_GRADES.omri` — different parameters, specs, hidden cards). ADAMA is already the multi-batch/extra-parameter style.

---

## 6. Evidence — PDF / print today

- **Mechanism:** `window.print()` on an injected HTML string (`QualityCheck.jsx` `printReport`, ~line 345–527). The report `<style>` sets `@page { size: A4 portrait; margin: 12mm }`. There is a `#print-area` container and an `afterprint` cleanup.
- **No PDF library** anywhere (`package.json` deps = `@supabase/supabase-js`, `react`, `react-dom` only; grep for jsPDF/html2canvas/react-to-print/@react-pdf/puppeteer = **no matches**). "Download PDF" = browser Print dialog → Save as PDF.
- **What needs adding for COA:** a **landscape** `@page` for wide multi-batch tables, column-width scaling for N batch columns, and (optionally) a dedicated library if a true one-click download without the print dialog is required (see §12.7).

---

## 7. Project conventions (confirmed by reading)

- **Migrations:** numbered `NNN_snake_case.sql` under `supabase/migrations`, highest existing = **`047`**. **Next number = `048`.** Each file is a self-contained, **re-runnable** script (drop-if-exists / if-not-exists guards), run manually in the Supabase SQL editor (header comments say so). Heavy header comment documenting GOAL / APPLY ORDER / SAFETY / ROLLBACK is the house style.
- **RLS style:** `alter table … enable row level security;` then named policies. Transient/live tables use permissive `anon`+`authenticated` policies (018/020/028/038). **QC-sensitive draft data uses the stricter posture of `040`: authenticated-only, gated by `public.is_qc_user()` (SECURITY DEFINER, pinned `search_path`, JWT-phone match against `app_users`), with no anon and no delete policy.** COA drafts contain in-progress certificate data → **use the `040` posture.**
- **Naming:** tables snake_case; FG-related tables prefixed `qc_fg_` / `fg_`. Components PascalCase `.jsx`; data config in `src/data/*.js`; shared hooks/utils in `src/utils/*.js`. Draft localStorage keys `draft:<uid>:<section>:<name>`.
- **Frontend config:** env via `import.meta.env.VITE_*`; client guarded by `supabaseReady`.

---

## 8. DESIGN PLAN

### 12.1 Existing tables & authoritative source fields (concrete)

- **Authoritative source:** `quality_control_records` (`tab='fg'`). Lab values + identity live in `values jsonb`; identity keys `date, batch_no, product, grade, dryer` (+ `time, end_time, brand`). Generated key `fg_submission_key` and unique index `quality_control_records_fg_submission_key_uq` enforce one record per batch identity (`041`).
- **Supporting:** `qc_fg_sieve_readings`, `qc_fg_moisture_readings`, `qc_activity_draft`, `fg_shared_draft`. COA **reads** `quality_control_records` as its source and **never mutates it** on ordinary edits (spec §6).

### 12.2 Proposed COA tables (migration `048_coa_module.sql`)

Model the draft table directly on `fg_shared_draft` (040) so the proven revision/finalize/RLS patterns carry over. Three tables:

**(a) `coa_draft`** — one editable certificate in progress (the active report, single source of truth after load):
```
coa_draft (
  id            uuid pk default gen_random_uuid(),
  party_key     text not null,                 -- e.g. 'lohiya','export','adama','farmalinx'
  template_version integer not null default 1, -- party template version pin
  product       text,                          -- FG product id
  header        jsonb not null default '{}',   -- editable header/dispatch/date/vehicle/qty/packing/remarks
  edited_values jsonb not null default '{}',   -- per-batch editable result overrides (keyed by batch entry id → {field:value})
  spec_snapshot jsonb not null default '{}',   -- spec text/units captured at creation (party template snapshot)
  batch_order   jsonb not null default '[]',   -- ordered list of coa_batch_entry ids (column order)
  revision      integer not null default 0,    -- optimistic concurrency (REUSE 040 pattern)
  status        text not null default 'draft', -- 'draft' | 'finalized'
  finalized     boolean not null default false,
  created_by    text, updated_by text,
  created_at    timestamptz default now(),
  updated_at    timestamptz default now(),
  last_saved_at timestamptz default now()
)
-- No hard uniqueness beyond id (a party may legitimately have several drafts);
-- optionally a partial unique index on (party_key, product) where status='draft'
-- if the client wants one open draft per party+product.
```

**(b) `coa_batch_entry`** — one row per batch added to a COA (one PDF column each):
```
coa_batch_entry (
  id             uuid pk default gen_random_uuid(),
  coa_draft_id   uuid not null references coa_draft(id) on delete cascade,
  source_record_id uuid references quality_control_records(id), -- the authoritative row this batch loaded from
  batch_no       text not null,
  log_date       date, product text, grade text, dryer text,    -- resolved identity (disambiguation result)
  loaded_values  jsonb not null default '{}',  -- immutable snapshot of source values at add time
  position       integer not null default 0,   -- column order
  created_at     timestamptz default now(),
  unique (coa_draft_id, batch_no, log_date, grade, dryer)       -- never duplicate a batch column
)
```
The `unique (coa_draft_id, batch_no, log_date, grade, dryer)` constraint directly satisfies spec §4 "never duplicate existing batch columns." Editable per-batch overrides live in `coa_draft.edited_values[entry_id]`, so adding/removing a batch never touches other batches' edits (spec §4, §2.7).

**(c) `coa_issued`** — immutable issued snapshot written at Finalize (spec §7):
```
coa_issued (
  id             uuid pk default gen_random_uuid(),
  coa_draft_id   uuid references coa_draft(id),
  certificate_no text not null,
  party_key      text not null, template_version integer not null,
  snapshot       jsonb not null,               -- full rendered certificate state (header + all batch columns + specs)
  supersedes     uuid references coa_issued(id),-- a correction creates a NEW issued cert that supersedes the old
  issued_by      text, issued_at timestamptz default now(),
  finalize_key   text generated always as (certificate_no) stored,
  unique (certificate_no)                        -- idempotent finalize (REUSE 041 pattern)
)
```
`supersedes` implements "corrections create a superseding certificate" (spec §7). `snapshot` is immutable; audit history (old values) may be kept inside `coa_draft.edited_values`/a `__hist` sub-object (§3.3) but is **never rendered** in the active COA or `coa_issued.snapshot`.

**RLS (all three, using the 040 posture):** `enable row level security`; authenticated QC users only, gated by `public.is_qc_user()` for select/insert/update; **no anon**, no delete policy. Signature/approval/conformity fields additionally UI-gated by `user.role`. (A finer-grained server check for signature edits can reuse the `is_qc_user()` helper pattern with a role check if required.)

**Concurrency column:** `coa_draft.revision` — identical semantics to `fg_shared_draft.revision`.

**Next migration number: `048`.** Follow the re-runnable, heavily-commented house style; additive only; include a 36h active view `coa_draft_active` (`finalized=false and last_saved_at > now() - interval '36 hours'`, `security_invoker=true`) mirroring 040.

### 12.3 Editing permissions & persistence

- **Role-gated fields (spec §5):** signatures, approvals, official conformity statements → editable only when `user.role === 'admin'` (or a dedicated QC-approver section). Everything else (header fields, result cells, specs/units subject to authorization, remarks, dates, vehicle no, qty/packing) editable by any QC user.
- **Where role lives:** `user` prop `{id,name,role,sections}` (from `app_users` via `App.jsx`); server authority `is_qc_user()` (040). Mirror UI gating with RLS/column-level checks.
- **Persistence:** debounced autosave (~900 ms, reuse the FG timing) → version-checked UPDATE of `coa_draft` (revision+1). `tested_by`/author auto-fills from `user.name`.

### 12.4 "Latest edited value REPLACES previous value" everywhere (spec §2, HIGHEST PRIORITY)

State model (mirrors the FG shared-draft design that already satisfies the identical FG requirement):

1. **Draft is the single source of truth after load.** On open, read `coa_draft` + its `coa_batch_entry` rows; initial values come from `coa_batch_entry.loaded_values` (snapshot of authoritative source). From then on the **active report renders exclusively from `coa_draft` state** (header + `edited_values` overriding `loaded_values` per cell).
2. **Edit = in-place replace, never append.** A field edit writes `edited_values[entryId][fieldId] = newValue` (object-key assignment, not array push). The renderer reads `edited_values[...]` with fallback to `loaded_values[...]`, so the new value *replaces* the display — the old value is not shown anywhere in the active report.
3. **Preview & PDF read the same `coa_draft` state** (same HTML builder as the editable report → preview==PDF by construction; see §12.7).
4. **Persist** via version-checked UPDATE; **reopen** reads the highest-revision `coa_draft` → latest values restored.
5. **Multi-device:** another authorized device loads the same `coa_draft` by id; the 15 s poll + `revision` guard ensure it sees the latest and that a stale write cannot clobber it. Conflicts surface via the `mergeFgPayload`-style merge (§3.1).
6. **localStorage bounded (spec §2.9):** localStorage holds only a per-user working cache keyed `draft:<uid>:qc:coa:<draftId>`; on load the **DB draft (highest revision) wins** and localStorage is reconciled to it. Never apply a localStorage value over a newer DB revision. On finalize/close, clear the COA localStorage key (reuse `clearDraftKey`).
7. **Audit history** (old values) may be retained in a `__hist` sub-object but is excluded from the active render and from `coa_issued.snapshot` (§3.3 pattern).

Original `quality_control_records` rows are **never written** by ordinary COA edits — only `coa_draft`/`coa_batch_entry` are. A source correction is a separate authorized workflow (spec §6).

### 12.5 Concurrency & duplicate prevention

- **Revision check:** every `coa_draft` save is `.eq('revision', baseRev)` (reuse `saveFgSharedDraft`). Stale write → re-pull + merge, never clobber (spec §2.10).
- **Request ordering for autosave:** debounce + a per-identity "pushed signature" guard (`fgSharedPushedSig` equivalent) so an identical payload is not re-sent and an in-flight older response cannot overwrite (the revision check is the hard guarantee).
- **Idempotency keys:** `coa_issued.certificate_no` unique (DB) + a frontend `lastSavedSig`-style guard on Save/Finalize/Print so repeated clicks never create duplicate issued certs or batch columns (reuse `041` + `lastSavedSig`). Add-batch idempotency is the `coa_batch_entry` unique constraint (§12.2a).

### 12.6 Template mapping for the 15 parties

- **Storage: code config** (consistent with `uplData.js`/`qualityData.js`). Add a new `src/data/coaTemplates.js` exporting a per-party config object keyed by `party_key`:
  ```
  { heading, materialName, parameters:[{id,group,parameter,type,rule,specDisplay,unit,order}],
    batchColumnLayout, headerFields:[...], dispatchFields:[...], mfgExpiry:{...},
    qtyPacking:[...], remarks, conformityStatement, footer, signatureBlocks:[...],
    pagination:{orientation,pageSize} }
  ```
- **Reuse existing parameter arrays** for the 11 parties that already exist (`UPL_GRADES.export/omri`, `TABLE_GRADES[...]`, `ADMA_EXTRA_PARAMS`) rather than re-transcribing them. ADAMA keeps its multi-batch/extra-param (drop-test) layout.
- **Author the 4 missing parties** (FARMALINX, HAYCHEM, McDONALD, PRATASHA) from the reference images. **These values are not in the repo and must not be invented** — transcribe heading/material/parameters/specs from the images; where an image detail is unreadable, mark it `TODO: confirm from reference` rather than guessing.
- `template_version` on `coa_draft`/`coa_issued` pins the config version so an issued certificate's layout is reproducible even if the template later changes.

### 12.7 PDF generation

- **Primary approach (recommended): reuse the existing `window.print()` HTML-string technique.** Build one `buildCoaHtml(draftState)` function; the **editable preview and the print/PDF use the exact same HTML** → preview==PDF guaranteed (spec §2.3). Add a **landscape** `@page { size: A4 landscape }` branch and width-scaling for N batch columns (e.g. `table-layout:fixed`, per-column `width:calc(.../N)`, font down-scaling past a column threshold) so wide multi-batch certs fit. "Download" = browser print-to-PDF (same as FG today).
- **Optional upgrade:** if the client needs a true one-click file download (no print dialog), add **`jspdf` + `html2canvas`** (pin exact versions). Render the same `#coa-print-area` HTML to canvas → PDF. Keep the HTML identical to preview so the guarantee holds. This adds the only new runtime deps; flag for approval before adding.
- Do **not** introduce `@react-pdf` (would duplicate the layout logic and risk preview≠PDF).

### 12.8 Exact files to add/change & migrations

**Migrations (new):**
- `supabase/migrations/048_coa_module.sql` — `coa_draft`, `coa_batch_entry`, `coa_issued`, `is_qc_user()`-gated RLS, `coa_draft_active` view. (Additive, re-runnable, 040/041 posture.)

**Frontend (new):**
- `src/data/coaTemplates.js` — per-party config (reusing `uplData.js` arrays for the 11 existing; 4 new transcribed from images).
- `src/components/QualityCheck/Coa/CoaSection.jsx` — the COA sub-section root (party pick, batch picker, editable report, preview, finalize, print/download).
- `src/components/QualityCheck/Coa/CoaBatchPicker.jsx` — batch lookup + **ambiguity disambiguation** UI (product/grade/mfg date/dryer).
- `src/components/QualityCheck/Coa/CoaEditableReport.jsx` — editable header + per-batch result columns (reuse `SpecTable`/`ResultBadge`/`evaluate`).
- `src/components/QualityCheck/Coa/coaHtml.js` — `buildCoaHtml(draftState)` shared by preview + print (landscape/scaling).
- `src/components/QualityCheck/Coa/useCoaDraft.js` — version-checked save/finalize + merge (clone of `saveFgSharedDraft`/`mergeFgPayload`/`finalizeFgSharedDraft`).
- `src/components/QualityCheck/Coa/CoaSection.css` — styles + print CSS.

**Frontend (change):**
- `src/components/QualityCheck/QualityCheck.jsx` — add `activeTab === 'coa'` branch beside `fg`: a section button next to the existing section switcher, render `<CoaSection user={user} />`, extend `handleTabChange`/reset for `'coa'`. (COA inherits the `quality` role gate from `App.jsx`.)

**Optional (if §12.7 upgrade chosen):** `package.json` — add pinned `jspdf`, `html2canvas`.

**Testing (new):** `vitest` + config (see §12.9), `src/components/QualityCheck/Coa/__tests__/*.test.js(x)`.

### 12.9 Test plan (maps to the task's 14 required tests)

**Framework:** no runner exists today. Recommend adding **Vitest** (`vitest`, `@testing-library/react`, `jsdom`) with a `test` script; alternatively follow the repo's existing `node:test` `.mjs` style (`dryerHistory.test.mjs`) for pure-logic tests. Reuse-logic (merge, revision, idempotency) is testable as pure functions without a DB.

| # | Test | What it asserts | Target |
|---|---|---|---|
| 1 | Edit replaces value in active report | `edited_values` override makes renderer show new value only; old absent | `coaHtml.js` / report render |
| 2 | Preview == active report | same `buildCoaHtml(state)` output for both | `coaHtml.js` |
| 3 | PDF == preview | PDF source HTML byte-identical to preview HTML | `coaHtml.js` |
| 4 | Reopen draft shows latest | load highest-revision `coa_draft` → latest values | `useCoaDraft` |
| 5 | Multi-device latest wins | poll + revision guard yields newest; stale write rejected | `useCoaDraft` save |
| 6 | Add batch preserves other edits | adding `coa_batch_entry` does not alter existing `edited_values` | reducer/`useCoaDraft` |
| 7 | Remove batch preserves others | removing one entry keeps others' edits & order | reducer |
| 8 | No duplicate batch column | unique `(coa_draft_id,batch_no,log_date,grade,dryer)` blocks dup | migration + add handler |
| 9 | Ambiguous batch prompts choice | >1 source match → picker shown, never auto-first | `CoaBatchPicker` |
| 10 | Stale autosave rejected | lower-revision update returns no row → merge, no clobber | `useCoaDraft` |
| 11 | localStorage never clobbers newer DB | load reconciles to higher DB revision | `useCoaDraft` load |
| 12 | Idempotent save/finalize/print | repeated clicks → one record (lastSavedSig + `certificate_no` unique) | save/finalize |
| 13 | Role gating | non-admin cannot edit signatures/approvals | `CoaEditableReport` + RLS |
| 14 | Source record untouched by COA edit | `quality_control_records` row unchanged after COA edits; correction is separate | integration |

Each test runs via the chosen runner (`vitest run` or `node --test`), not grep.

---

## 9. Conclusions & recommendations

1. **Reuse, don't reinvent.** `fg_shared_draft` (040) + its `QualityCheck.jsx` driver already implement the exact optimistic-concurrency, merge, finalize, and RLS behavior the COA's §2/§6/§7 require. `coa_draft` should be a near-clone; `useCoaDraft.js` a near-clone of `saveFgSharedDraft`/`mergeFgPayload`/`finalizeFgSharedDraft`.
2. **Duplicate prevention is a solved pattern** (041 partial unique index + frontend `lastSavedSig`). Apply it to `coa_batch_entry` (column dedup) and `coa_issued.certificate_no` (finalize dedup).
3. **Templates stay in code** (`coaTemplates.js`), reusing 11 existing party configs; only 4 parties (FARMALINX, HAYCHEM, McDONALD, PRATASHA) need new config, transcribed from the reference images — those details are genuinely absent from the repo and must not be invented.
4. **PDF = the existing `window.print()` HTML approach**, extended to landscape + column scaling, which makes preview==PDF automatic. A `jspdf`+`html2canvas` upgrade is optional and should be confirmed before adding deps.
5. **Next migration number is 048**; follow the re-runnable, SAFETY/ROLLBACK-commented, `is_qc_user()`-gated house style.
6. **Add a test runner (Vitest).** The 14-test plan cannot be satisfied with the current zero-runner setup except via ad-hoc `.mjs` files.

### Noted unknowns (not invented)
- FARMALINX, HAYCHEM, McDONALD, PRATASHA template content (headings, material names, parameters, specs, layout) — **not in the codebase**; transcribe from reference images; mark unreadable cells as TODO.
- `013_qc_views.sql` view bodies and `027_sheets_sync_requeue_qc_fg.sql` routing internals were summarized from their headers/role, not line-by-line; they do not alter the authoritative identity but should be re-read if COA ever writes to Sheets (it should not, mirroring 040).
- Exact reference-image details for per-party dispatch/vehicle/qty/packing/signature blocks are image-sourced and outside the repo.

### Security note
`.env` contains live Supabase and third-party keys. This report references env **key names only** and does not reproduce their values. If COA adds server-side checks, keep using the anon client + RLS (`is_qc_user()`); do not embed the service-role key in the frontend.
