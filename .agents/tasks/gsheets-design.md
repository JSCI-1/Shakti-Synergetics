# Google Sheets Sync — Technical Design

One-way sync **Supabase → Google Sheets** for the Dryer Operator module and the three
Quality Control sections (Raw Material, In-Process, Finished Goods). Supabase stays the
single source of truth; Google Sheets is a downstream, read-only reporting + field-change
history mirror. The sync path must never block, delay, or become the source of a Supabase
save, and every failed sync must be recoverable and retriable.

This design is grounded strictly in the inspected schema and UI documented in
`.agents/tasks/gsheets-inspection-mapping.md`. No table, column, or field name below is
assumed — each is taken verbatim from that report. Where that report flags a genuine gap
(e.g. RM/IP have no server-side save today), this design states the smallest-safe
decision and documents it rather than silently dropping the requirement.

Repository root: `c:\Users\tokek\Nashik JSCI\shakti-synergetics`.
Global constraint for the whole workflow: **no `git push`, no PR, no commit, no
worktree** — all work stays as local uncommitted changes.

---

## 1. Overview

The system adds a **durable, field-level change-history outbox table** in Supabase
(`sheets_sync_outbox`) that is populated by **AFTER triggers** on the four in-scope data
tables. Each outbox row is one atomic unit of sync work: either a *field change event*
(for the append-only Field Change History tabs) or a *current-state snapshot* (for the
Current Records tabs), carrying a **stable, deterministic event ID** for idempotency and
a **sync status + retry counter** for recoverability.

A **Google Apps Script Web App** acts as the sync worker. Rather than Supabase pushing to
Apps Script (which would require the unconfirmed `pg_net`/`http` extension — see
inspection §6.3), the Apps Script **pulls**: a time-driven trigger calls a dedicated,
secret-guarded Supabase **Edge Function** (`sheets-sync-pull`) that returns a batch of
pending outbox rows; Apps Script writes them to the correct spreadsheet/tab, deduplicates
by event ID, and calls a second Edge Function (`sheets-sync-ack`) to mark them done or
failed. Polling is chosen deliberately as the robust default because it has **zero new
Postgres extension dependencies**, survives Apps Script downtime (rows wait in the
outbox), and makes retry trivial (unacked rows are simply re-served).

The service-role key never leaves Supabase: it lives only in the Edge Function secrets.
The browser/frontend is **not touched by the sync path at all** — it keeps using the anon
key exactly as today. A shared secret authenticates Apps Script → Edge Function calls.

```
┌─────────────┐  INSERT (unchanged)  ┌──────────────────────┐  AFTER trigger  ┌───────────────────┐
│  React app  │ ───────────────────► │ dryer_logs,          │ ──────────────► │ sheets_sync_outbox│
│ (anon key)  │                      │ dryer_hourly_draft,  │                 │ (durable, FIFO,   │
└─────────────┘                      │ quality_control_rec, │                 │  status+retry)    │
                                     │ qc_activity_draft    │                 └─────────┬─────────┘
                                     └──────────────────────┘                           │ pull (service role, server-side)
                                                                                         ▼
   ┌────────────────┐   write rows / dedup by event_id   ┌──────────────────────────────────────┐
   │ Google Sheets  │ ◄───────────────────────────────── │ Apps Script Web App (time-driven)      │
   │ 2 spreadsheets │   ack success/failure              │  → GET sheets-sync-pull  (shared secret)│
   └────────────────┘                                    │  → POST sheets-sync-ack  (shared secret)│
                                                          └──────────────────────────────────────┘
```

### Technology stack (locked once approved)

- **Database / outbox / triggers:** PostgreSQL (Supabase, PG 15+) — plain SQL, hand-run
  in the Supabase SQL Editor following the existing migration convention (see §9).
- **Sync worker:** Google Apps Script (V8 runtime) Web App, driven by a time-based
  trigger, using the built-in `SpreadsheetApp` and `UrlFetchApp` services and
  `PropertiesService` (Script Properties) for secrets.
- **Pull/ack API:** two Supabase **Edge Functions** (Deno/TypeScript),
  `sheets-sync-pull` and `sheets-sync-ack`, reusing the existing `sms-hook` function's
  **structure** — the `env()` trimming helper, `Deno.serve`, and the service-role
  `createClient` reading `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY` — but **not** its HTTP
  convention. `sms-hook` is an Auth hook, so it deliberately returns HTTP **200 with an
  `{error:{http_code,…}}` body** for most failures (Auth-hook semantics). The new
  functions are ordinary service endpoints and return **conventional status codes**
  (200 success, 401 bad secret, 500 server error), not the 200-wrapped error body
  (review finding #12). Reuse of the `standardwebhooks` dependency is **not** needed here
  because Apps Script is the caller (not Supabase Auth); a simple shared-secret header is
  used instead (see §7).
- **Secrets:** Supabase Edge Function secrets (service-role key, shared secret) +
  Google Apps Script Script Properties (shared secret, Edge Function URLs, spreadsheet
  IDs). No Supabase Vault, no `pg_net` — see §7 for the rationale.

No frontend framework, build, or client dependency changes. No TypeScript on the client.

---

## 2. Outbox vs plain row-webhook — decision and justification

**Decision: a durable field-level change-history outbox table (`sheets_sync_outbox`),
populated by DB triggers, polled by Apps Script.** A plain row-level Database Webhook is
rejected.

Justification against the inspected schema:

1. **Row webhooks cannot identify the individual field that changed or when.** The task
   requires per-field entry/update timestamps and an append-only "one event per actual
   field change" history. A row-level webhook delivers the whole new/old row; it cannot,
   on its own, tell which key inside `dryer_logs.log_rows` (24 hourly rows × ~18 keys) or
   inside `quality_control_records.values` (dozens of jsonb keys) was first typed vs
   later changed. A trigger function that diffs `OLD` vs `NEW` jsonb **can**, and emits
   one outbox row per changed field (inspection §1.2, §1.6 confirm all the field keys
   live inside jsonb blobs — exactly the case a row webhook cannot decompose).

2. **Durability / retriability.** A webhook fired by `pg_net` is fire-and-forget: if
   Apps Script is down or Google rate-limits, the event is lost. An outbox row persists
   with a `status` until acknowledged, satisfying "failed syncs must be
   recoverable/retriable."

3. **No new Postgres extension dependency.** Inspection §3.3/§6.3 confirm no `pg_net`,
   `http`, or `vault` are wired up. A pushed webhook requires enabling one of them in
   production; the polling outbox needs none. This is the smaller, safer, more reversible
   change (task requirement: "keep changes minimal and reversible").

4. **The base tables have no natural business key and FG/dryer saves are append-only
   INSERTs** (inspection §6.4). The outbox computes a stable identity per event (§4),
   decoupling dedup from the base tables' lack of a unique key.

### 2.1 `sheets_sync_outbox` table

New table (migration ≥ 021, see §9). Idempotent create via `create table if not exists`
(it is a brand-new table, so this never drops production data; the `drop … cascade`
pattern used by 018/020 is deliberately **avoided** here because this table accumulates
real pending work that must not be lost on re-run).

| Column | Type | Notes |
|---|---|---|
| `id` | bigint GENERATED ALWAYS AS IDENTITY PK | FIFO ordering / batch cursor |
| `event_id` | text NOT NULL UNIQUE | **stable deterministic dedup key** (§4) |
| `source_table` | text NOT NULL | `'dryer_logs'` \| `'dryer_hourly_draft'` \| `'quality_control_records'` \| `'qc_activity_draft'` |
| `source_pk` | text NOT NULL | the base row's `id`, **always written and compared as `NEW.id::text`** (base PKs are `uuid`, this column is `text` — every write and every lookup casts, so no `uuid = text` type error; review finding #6). **Which id per path:** for `source_table='dryer_hourly_draft'` it is the **draft row's** `id` (stable per `(dryer_type,log_date,hour)`); for `source_table='dryer_logs'` it is the **log row's** `id`; for `source_table='quality_control_records'` it is the QC row's `id`. The two Dryer paths therefore live in **different id spaces** disambiguated by `source_table` (review finding #3) |
| `record_kind` | text NOT NULL | routing discriminator: `'dryer'`, `'qc_rm'`, `'qc_ip'`, `'qc_fg'` (§5) |
| `event_type` | text NOT NULL | `'field_change'` (history) \| `'current_snapshot'` (current records) |
| `field_path` | text | for `field_change`: logical field key in the `<source_shape>.<key>` grammar of §3.2, e.g. `values.temp_inlet` or `values.fg_moisture`; NULL for snapshots |
| `hour` | text | for `dryer_hourly_draft` field changes: the draft row's `hour` column (TIME_SLOT label, e.g. `'08:00'`), so Field Change History attributes the hour without encoding it in `field_path`; NULL otherwise |
| `old_value` | text | prior value (NULL on first entry) |
| `new_value` | text | new value (text; never type-coerced — inspection §6.7) |
| `change_class` | text | `'entry'` (first non-empty persist) \| `'update'` (later change) — see §3 |
| `field_entry_ts` | timestamptz | server time of first entry of this field (§3) |
| `field_update_ts` | timestamptz | server time of this change if an update; NULL on entry |
| `record_ts` | timestamptz | the base row's own `created_at`/`updated_at` (existing row ts) |
| `payload` | jsonb | for `current_snapshot`: the full current-state column set for the tab (§5), including the `final_submission_ts` key (§3.1) |
| `routing_label` | text | **human-readable label only, never read by code** (e.g. `'Dryer Operator Records / Current Records'`). Apps Script derives routing solely from `record_kind`+`event_type` (§5.1); this column exists for operators eyeballing the table (review finding #9) |
| `status` | text NOT NULL DEFAULT `'pending'` | `'pending'` → `'in_progress'` → `'done'` \| `'failed'` |
| `retry_count` | int NOT NULL DEFAULT 0 | incremented on each failed attempt |
| `last_error` | text | last failure message (truncated) |
| `locked_at` | timestamptz | set when a batch is served; stale locks reclaimed (§6) |
| `created_at` | timestamptz NOT NULL DEFAULT now() | enqueue time (timezone-aware, server-side) |
| `synced_at` | timestamptz | set on successful ack (Sheets-sync ts) |

Indexes: `unique (event_id)`; `index on (status, id)` for the FIFO pending scan;
`index on (source_table, source_pk, field_path, change_class)` for the `field_entry_ts`
carry-forward lookup (§3.2, review finding #3). All created with `if not exists`.

**RLS:** `enable row level security`. **No `anon` and no `authenticated` policy is
created** for this table — deliberately. The browser must never read or write the outbox,
and under RLS-with-no-policy all access from `anon`/`authenticated` is denied by default,
while the **trigger functions run as the table owner** (they are `SECURITY DEFINER` with a
pinned `search_path`, see §3/§7/§10) and the **Edge Function uses the service-role key**
which bypasses RLS. This is the
tightest posture and preserves the existing permissive RLS on the four data tables
untouched. (Contrast with 018/020 which needed anon/authenticated policies because the
browser writes them directly; the outbox is never browser-facing.)

---

## 3. Individual-field timestamp capture

Timestamps are generated **server-side** inside the trigger functions using
`now()` / `timezone('Asia/Kolkata', now())` (timezone-aware). They are stored in the
**outbox and ultimately in Google Sheets only** — no timestamp label, badge, column, or
icon is added beside any input box in the website UI, and timestamps already shown in the
UI (e.g. the display-only `values.timestamp` string in `dryer_hourly_draft`, inspection
§1.2) are preserved and synced as-is, never used for ordering.

### 3.1 The five distinct timestamps (kept separate, never conflated)

The task requires five timestamp kinds kept distinct. Each maps to exactly one concrete
store, and **`record_ts` and `final_submission` are two different values** even though,
for `dryer_logs` / `quality_control_records(tab='fg')`, the final-submission value is
*read from* the base row's `created_at` — it is written into its **own** payload key and
is never read back out of the `record_ts` column:

```
1. field_entry_ts   → outbox column  field_entry_ts
2. field_update_ts  → outbox column  field_update_ts
3. record_ts        → outbox column  record_ts   (base created_at / updated_at /
                                                   last_saved_at — the existing row ts)
4. final_submission → current_snapshot payload key  payload.final_submission_ts
                      (sourced from dryer_logs.created_at /
                       quality_control_records.created_at — NOT reusing the record_ts
                       column; it lives only in the snapshot payload)
5. synced_at        → outbox column  synced_at   (Sheets-sync ts)
```

- **field-entry ts** (`field_entry_ts`): server time when a field key first receives a
  non-empty value. Emitted once per field, on the first persist. Written with
  `change_class='entry'`.
- **field-update ts** (`field_update_ts`): server time when a previously non-empty field
  changes to a different non-empty value. Written with `change_class='update'`; the
  original entry event stays in history (append-only — never overwritten).
- **existing row/record ts** (`record_ts`): the base row's own `created_at`
  (`dryer_logs`, `quality_control_records`) or `updated_at`/`last_saved_at`
  (`dryer_hourly_draft`, `qc_activity_draft`). Pre-existing / historical. Synced as-is.
- **final-submission ts** (`payload.final_submission_ts`): for the permanent records,
  the base row `created_at` at INSERT time of `dryer_logs` /
  `quality_control_records(tab='fg')`, written into its **own** `current_snapshot` payload
  key so the "Current Records" tab shows when the log/report was finalized. It is a
  separate value from `record_ts` and is **never** stored in or read from the `record_ts`
  column — this keeps the two from ever being conflated (review finding #1).
- **Sheets-sync ts** (`synced_at`): set by `sheets-sync-ack` when Apps Script confirms
  the write. Distinct from all of the above.

### 3.2 How entry-vs-change is detected per source table

Because the per-field values live inside jsonb (dryer `log_rows[]` and `values`, QC
`values`), the trigger function diffs `OLD` vs `NEW` jsonb key-by-key. The rule:

- key absent/empty in `OLD` **and** non-empty in `NEW` → **entry** event (set
  `field_entry_ts = now()`, `field_update_ts = NULL`).
- key non-empty in both and `OLD <> NEW` → **update** event (set `field_update_ts =
  now()`; set `field_entry_ts` by the carry-forward lookup below).
- key unchanged → no event (prevents duplicate current rows and history noise).

**`field_entry_ts` carry-forward on an update (review finding #3, mechanism specified).**
The original entry timestamp for a field lives only on a *prior outbox row* (the draft
`values` jsonb holds no per-field entry time), so the update trigger reads it back
explicitly:

```sql
select o.field_entry_ts
  into v_entry_ts
  from sheets_sync_outbox o
 where o.source_table = TG_TABLE_NAME
   and o.source_pk    = NEW.id::text     -- always cast; column is text, PK is uuid (finding #6)
   and o.field_path   = v_field_path
   and o.change_class = 'entry'
 order by o.id
 limit 1;
-- v_entry_ts is NULL when no prior entry row exists (field first seen pre-deploy,
-- i.e. historical data) → the update event carries field_entry_ts = NULL (we never
-- fabricate an entry time; §3.5).
```

This lookup is made cheap by a dedicated index
`create index if not exists sheets_sync_outbox_entry_lookup
  on sheets_sync_outbox (source_table, source_pk, field_path, change_class)`
(declared in §2.1). The append-only Field Change History already preserves the original
entry row regardless, so even when carry-forward yields NULL the entry event is not lost.

**Carry-forward is implicitly scoped correctly per path (review finding #3).** The lookup
keys on `(source_table, source_pk, field_path, change_class)` with `source_pk = NEW.id::text`.
For the Dryer **history** path `source_table='dryer_hourly_draft'` and `source_pk` is the
draft row's `id`, which is unique per `(dryer_type, log_date, hour)` (the draft's upsert
key, inspection §1.3) — so the carry-forward is implicitly scoped to exactly one
`(dryer_type, log_date, hour)` draft row and never bleeds the entry ts of one hour/day into
another. For the Dryer **snapshot** path `source_table='dryer_logs'` with a different `id`
space; the two never collide because `source_table` is part of every lookup key. For QC,
`source_table='quality_control_records'` and `source_pk` is that row's `id`; see the QC
diff body below for how the *previous-identity* row (not `source_pk`) drives entry/update
classification there.

**`field_path` grammar (one grammar, used consistently — review finding #6).** A
`field_path` is always `<source_shape>.<field_key>` taken from the *actual* source row
shape, never from a different table's shape:

| Source table | `field_path` grammar | `hour` attribution |
|---|---|---|
| `dryer_hourly_draft` | `values.<key>` e.g. `values.temp_inlet` (keys per inspection §1.2) | the draft row's own `hour` column is copied to the outbox `hour` column (see §2.1) — the hour is **not** encoded as an array index |
| `quality_control_records` | `values.<key>` e.g. `values.fg_moisture` | n/a |

The earlier illustrative `log_rows[08:00].temp_inlet` form is **not used**: Dryer
field-change history is sourced from `dryer_hourly_draft` (whose per-field values live
under `values`, keyed by the row's `hour` column), never from the final log's `log_rows`
array.

#### 3.2.0 Measurement-key allow-list per record kind (review finding #1)

The diff loop that produces `field_change` events **iterates an explicit per-record-kind
allow-list of measurement keys only**. It never iterates "every key in `values`", because
the FG writer (verified in `handlePrint`) stores *measurement* values **and** *meta /
identity* keys in the same `values` jsonb:

```js
values: { ...captured /* measurements */, date, shift:null, batch_no, time, brand,
          product: fgSelected, grade: uplGrade, dryer: fgDryer }
```

If the diff iterated all keys, a change to `brand`, `time`, `product`, etc. — and the
always-`null` `shift` — would emit spurious `field_change` rows into the Field Change
History tab, polluting the "one event per actual field change" guarantee. The identity
keys (`dryer`, `batch_no`, `date`) are *part of the identity tuple* (§3.2 QC body) and are
likewise **not** field-change events. The allow-lists are taken verbatim from the
inspection field map (keys = jsonb keys inside `values`):

- **`qc_fg` allow-list** (inspection §4.4 — Core WDG + UPL Export + UPL OMRI measurement
  keys only):
  `fg_sulphur, fg_susp, fg_moisture, fg_bulk, fg_wetSieve, fg_drySieve, fg_ph,
  fg_wettability, fg_foam_start, fg_foam_1min,
  upl_exp_ps_10, upl_exp_ps_6, upl_exp_ps_1, upl_exp_ws_160, upl_exp_ws_25,
  upl_exp_df_0, upl_exp_df_1, upl_exp_df_2, upl_exp_df_5, upl_exp_wps, upl_exp_alk,
  upl_exp_disp,
  upl_omri_ps_10, upl_omri_ps_6, upl_omri_ps_1, upl_omri_ds_500, upl_omri_ds_106,
  upl_omri_disp_self, upl_omri_disp_1h, upl_omri_disp_24h, upl_omri_ws_160,
  upl_omri_ws_25`.
- **`qc_rm` allow-list** (inspection §4.2):
  `sulphurPowder_purity, sulphurPowder_meshSize, ligno_ph, ligno_solubility,
  ligno_moisture, clay_ph, clay_sed10, clay_sed30, clay_moisture, dn_ph, dn_solubility,
  dn_moisture, dn_solid, coal_moisture, mm_density, mm_diameter, mm_finish`.
- **`qc_ip` allow-list** (inspection §4.3):
  `ip_moisture_calc, ip_sulphur_calc, ip_susp_calc, ip_wetsieve_calc` (plus `ip_mill_rows`
  handled as a whole-value jsonb field — one `field_change` on any change to the array,
  since per-mill diffing is out of scope for v1; documented).

**Explicitly excluded from field-change emission for every QC record kind** (meta /
identity, never measurements): `date, tested_by, shift, batch_no, time, brand, product,
grade, dryer`. These still flow into the **Current Records** snapshot payload (§5.3) —
they are suppressed only from the **Field Change History** diff.

- **Dryer allow-list** (`dryer_hourly_draft.values`, inspection §1.2 — all are
  operator-entered measurements):
  `temp_inlet, temp_outlet, temp_actual, temp_fbd1, temp_fbd2, temp_chamber,
  atomizer_freq, feed_fc, pressure, pt_temp, batch_no, bags_per_hr, bag_size_wt,
  kg_per_hr, colour, id_frequency, remarks`. **Excluded:** the display-only `timestamp`
  key and the client-only `saved` boolean (inspection §1.2) — `timestamp` is a UI display
  string (synced only inside the snapshot, never as a field-change event) and `saved` is
  stripped before the upsert so it never reaches the DB.

The allow-lists live as constant arrays in migration `022` (one per record kind) so the
trigger loops `foreach k in array <allow_list>` rather than over `jsonb_object_keys`.

Per source table (exact save mechanics from inspection §2):

- **`dryer_hourly_draft` (per-hour 💾 Save, UPSERT on `(dryer_type,log_date,hour)`):**
  this is where live per-hour field entry actually happens, so this is the **primary
  source of field-entry/field-update timestamps for Dryer**. The trigger loops the
  **Dryer allow-list** (§3.2.0) with the same `nullif(trim(...),'')` empty-predicate used
  by the QC body:
  - **AFTER INSERT:** for each allow-listed key, `v_new := nullif(trim(NEW.values->>k),'')`;
    if `v_new is not null` → emit **entry** (`field_entry_ts = now()`).
  - **AFTER UPDATE:** for each allow-listed key, compare
    `v_old := nullif(trim(OLD.values->>k),'')` vs `v_new := nullif(trim(NEW.values->>k),'')`:
    `v_old is null and v_new is not null` → **entry**; `v_old is not null and v_new is not
    null and v_new <> v_old` → **update** (`field_update_ts = now()`, `field_entry_ts` via
    carry-forward §3.2); otherwise no event.

  Here `OLD` exists (UPSERT→UPDATE), so no previous-row `select` is needed — the trigger
  diffs `OLD.values` vs `NEW.values` directly. One event per changed field (not per row)
  satisfies "one event per actual field change." The outbox `hour` column is set from
  `NEW.hour` (§2.1).

- **`dryer_logs` (final "Save Log Sheet", append-only INSERT):** this is the permanent
  finalize. An AFTER INSERT trigger emits **one `current_snapshot`** event (the whole log
  sheet state for the Current Records tab) plus, for completeness of history, it does
  **not** re-emit per-field entry events for the 24 `log_rows` (those were already
  captured live from `dryer_hourly_draft`); re-emitting would double-count. Decision:
  **`dryer_logs` contributes the authoritative current snapshot + the final-submission
  ts; `dryer_hourly_draft` contributes the field-change history.** This cleanly separates
  the Current Records tab (final state) from the Field Change History tab (live edits)
  and avoids duplicate history. Documented as the smallest-safe choice.
  **Known limitation (review finding #11):** the per-hour 💾 Save is optional — an
  operator can fill the grid and click "Save Log Sheet" without ever saving a draft hour.
  Such a log produces a `dryer_logs` **current snapshot but no field-change history**
  (there were no `dryer_hourly_draft` writes to observe). This is intended behavior for
  v1, not a defect: the Current Records tab is still complete; only the per-field edit
  trail for that specific log is absent. If per-field history for direct final saves is
  later required, the fix is upstream (emit draft rows, or diff `log_rows` in the
  `dryer_logs` trigger) — flagged, not done here.

- **`quality_control_records` (FG finalize, append-only INSERT, tab='fg'):** an AFTER
  INSERT trigger emits one `current_snapshot` for the FG Current Records tab. Since each
  Print/Download is a fresh INSERT with no prior row to diff, **field-change history for
  QC is derived by diffing against the most recent previous `quality_control_records` row
  for the same logical identity.** The FG writer stores `date`, `values->>'batch_no'`,
  and (for RM/IP) `tested_by` as **NULL when empty** (verified in `handlePrint`:
  `date: date || null`, `values.batch_no: fgBatchNo || null`), and SQL `NULL = NULL` is
  not true, so the identity must be **NULL-safe** or two un-dated reports for the same
  batch would each look like a first-ever identity and wrongly emit all-`entry` events
  (review finding #4). The identity is therefore defined with `coalesce(...,'')` over the
  `values` keys (which the writer populates consistently):

  ```sql
  -- logical identity tuple for a quality_control_records row:
  (tab,
   coalesce(values->>'dryer',   ''),
   coalesce(values->>'batch_no',''),
   coalesce(values->>'date', date::text, ''))
  ```

  First-ever row for an identity → all non-empty allow-listed fields are `entry` events;
  subsequent rows → changed allow-listed fields are `update` events. **When all identity
  components are empty** (no dryer, batch, or date entered), the coalesced tuple is
  `(tab,'','','')` — a single **singleton identity** per `tab`; the design treats such
  rows as that one identity and emits `entry` events for the first and `update` diffs
  thereafter (documented behavior, not an error). This gives real field-change history
  despite the append-only design.

  **Explicit QC trigger body (review finding #2).** Because the base write is an INSERT,
  there is **no `OLD` row**; the trigger must itself `select` the previous same-identity
  row and loop the allow-listed keys. The diff is fully specified below (mirrors the
  dryer rule; `nullif(trim(...),'')` is the single, consistent empty-predicate used
  everywhere):

  ```sql
  -- AFTER INSERT ON quality_control_records (fires for tab in 'rm'/'ip'/'fg')
  -- 1. find the previous same-identity row (NULL-safe, excluding this NEW row):
  select q.*
    into v_prev
    from quality_control_records q
   where q.tab = NEW.tab
     and q.id <> NEW.id
     and coalesce(q.values->>'dryer',    '') = coalesce(NEW.values->>'dryer',    '')
     and coalesce(q.values->>'batch_no', '') = coalesce(NEW.values->>'batch_no', '')
     and coalesce(q.values->>'date', q.date::text, '')
       = coalesce(NEW.values->>'date', NEW.date::text, '')
   order by q.created_at desc
   limit 1;                       -- v_prev may be NULL (first row for this identity)

  -- 2. loop ONLY the allow-list for NEW.tab (§3.2.0); meta/identity keys never iterated:
  foreach v_key in array v_allow_list_for(NEW.tab) loop
    v_new := nullif(trim(NEW.values->>v_key), '');
    v_old := nullif(trim(coalesce(v_prev.values->>v_key, '')), '');  -- '' when v_prev NULL

    if v_old is null then
      -- field was empty/absent before (or no prior row) → ENTRY on first non-empty value
      if v_new is not null then
        -- emit field_change: change_class='entry', old_value=NULL, new_value=v_new,
        --                     field_entry_ts = now(), field_update_ts = NULL
      end if;
    elsif v_new is not null and v_new <> v_old then
      -- field changed to a different non-empty value → UPDATE
      -- emit field_change: change_class='update', old_value=v_old, new_value=v_new,
      --                     field_update_ts = now(),
      --                     field_entry_ts  = carry-forward lookup (§3.2) or NULL
    end if;
    -- (v_new = v_old, or v_new empty) → no event (prevents history noise)
  end loop;

  -- 3. emit exactly one current_snapshot (payload per §5.3) for this row.
  ```

  `field_path` for each emitted event is `values.<v_key>` (§3.2 grammar). The carry-forward
  lookup for an `update`'s `field_entry_ts` is the §3.2 query keyed on
  `(source_table='quality_control_records', source_pk=NEW.id::text, field_path, 'entry')`.
  Note the QC `source_pk` is `NEW.id::text` (this row), while the *previous-identity* row
  drives the `v_old` comparison — these are deliberately different: the identity match
  finds what to diff against, `source_pk` labels the event's own row.

- **`qc_activity_draft` (live FG feed, UPSERT on `(dryer,log_date,grade)`):** optional
  secondary live feed. Decision: **not synced in v1** to avoid two sources writing the FG
  tabs and to keep the Finished Goods Current Records tab fed solely by the authoritative
  `quality_control_records(tab='fg')`. Documented; can be added later as a separate
  "FG Live Feed" tab without schema change. (Keeps changes minimal; avoids mixing
  draft+final in one current-records tab, which the task forbids.)

### 3.3 RM / IP gap (inspection §6.1) — explicit decision

The QC Raw Materials and In-Process tabs **never write to Supabase today** (inspection
§2.3/§2.4; `handlePrint` is guarded to `activeTab==='fg'`). Therefore **no server-side
RM/IP data exists to sync**. This design does **not** fabricate it and does **not** change
the client in this step. Decision and smallest-safe handling:

- The outbox, triggers, routing, and both QC spreadsheet tab-sets for RM and IP are
  **fully specified and created now** (the trigger on `quality_control_records` already
  routes `tab='rm'`/`'ip'` correctly — §5). They simply stay empty until an upstream
  RM/IP finalize path is added.
- Adding that finalize path (a client change in `QualityCheck.jsx` to `insert` a
  `tab='rm'`/`'ip'` row on Print/Download, mirroring the FG writer) is **out of scope for
  this sync design** but is called out as a **required predecessor** for RM/IP data to
  appear in Sheets. Flagged to the planner (see §11, item A). This matches inspection
  §6.1 ("flagged, not fixed").

### 3.4 Draft-vs-finalized distinction preserved

The triggers never set, clear, or infer any "finalized" flag. `dryer_hourly_draft` /
`qc_activity_draft` rows remain drafts; `dryer_logs` / `quality_control_records` remain
the permanent records. The outbox merely observes. No draft is marked finalized.

### 3.5 Pre-existing historical data — no fabricated entry times

The triggers fire only on **new** INSERT/UPDATE after deployment. Rows that already exist
in `dryer_logs` / `quality_control_records` / the draft tables at deploy time are **not**
back-filled and get **no fabricated `field_entry_ts`**. If a future field update touches a
historical field, the event is correctly classified `update` with a real
`field_update_ts` and a NULL `field_entry_ts` (we never invent the original entry time).
Documented explicitly per the task.

---

## 4. Stable, deterministic event IDs (idempotency)

Each outbox row carries `event_id` = a deterministic string that is **stable under replay
at the trigger layer** — it is built only from values that are themselves stable across
trigger invocations (no `now()`, no wall-clock), so a corrective re-run, a manual replay,
or a repeat UPSERT that produces the same change collapses to the same `event_id` and is
deduped by `on conflict (event_id) do nothing`. Construction:

- **Field change event:**
  `md5(source_table || '|' || source_pk || '|' || field_path || '|' || change_class || '|' || coalesce(old_value,'∅') || '|' || coalesce(new_value,'∅') || '|' || extract(epoch from record_ts))`
  — unique per (row, field, class, old→new value, **base `record_ts`**). The timestamp
  component is the base row's own `updated_at`/`created_at`/`last_saved_at` (the monotonic
  source ts, review finding #2), **not** `now()` and **not** `field_entry_ts`/
  `field_update_ts`. Because the draft UPSERT bumps `updated_at` on every real save, two
  genuinely-distinct edits of the same field to the same value at different saves get
  different `record_ts` and are therefore two history rows (correct); a re-fire of the
  *same* save produces the same `record_ts` and dedups (correct). `field_entry_ts` /
  `field_update_ts` remain plain data columns, never part of the hash.
- **Current snapshot event:**
  `md5(source_table || '|' || source_pk || '|' || 'snapshot')`. `source_pk` is the base
  row `id`, unique per INSERT, so `'snapshot'` + `source_pk` is already unique;
  `record_ts` is deliberately **dropped** from the snapshot hash (review finding #8) — it
  was redundant. **This per-INSERT `event_id` is the delivery-dedup key only** (it ensures
  the same physical outbox snapshot is written to Sheets at most once); it is a **separate
  concern from the Current-Records *row* identity**, which is the stable logical business
  key of §5.2 (FG `(date, dryer, batch_no, grade)`, etc.). The "no duplicate current rows"
  guarantee is delivered by the §5.2 logical-key **upsert**, so a re-print of the same
  logical report — even though it is a new physical INSERT with a new snapshot `event_id`
  — upserts over the existing current row rather than appending a second one (review
  finding #1). The two keys intentionally live at different layers and must not be
  conflated.

`event_id` has a UNIQUE constraint; the trigger inserts with `on conflict (event_id) do
nothing`, so a replayed trigger is a no-op. Apps Script also keeps a dedup set of
processed `event_id`s (in a hidden `_SyncState` sheet, §6) so a re-served batch is written
at most once. Idempotency therefore holds at **both** ends, and — because the hash
excludes wall-clock time — holds **across** trigger invocations, not merely within one.

---

## 5. Routing — two spreadsheets, correct tab per event

Two separate Google spreadsheets (IDs stored in Apps Script Script Properties, never in
code or the DB):

**Spreadsheet 1 — "Dryer Operator Records"** (`SPREADSHEET_ID_DRYER`)
- Tab **"Current Records"** — latest state per log sheet, **one row per
  `(date, dryer_type)`** carrying only the meta / blower / footer fields (not the 24
  hourly rows); **no duplicate current rows**.
- Tab **"Hourly Readings"** — the 24 per-hour rows, **one row per
  `(date, dryer_type, hour)`** (review finding #5; matches inspection §4.1). Also
  upserted (no duplicate hour rows).
- Tab **"Field Change History"** — append-only, one row per actual field change.

**Spreadsheet 2 — "Quality Control Records"** (`SPREADSHEET_ID_QC`) — six tabs, sections
never mixed in one current-records tab:
- **"Raw Material – Current Records"**, **"Raw Material – Field Change History"**
- **"In-Process – Current Records"**, **"In-Process – Field Change History"**
- **"Finished Goods – Current Records"**, **"Finished Goods – Field Change History"**

### 5.1 Routing rule (deterministic, from the event)

`record_kind` + `event_type` fully determine the destination:

| `record_kind` | `event_type` | Spreadsheet | Tab |
|---|---|---|---|
| `dryer` | `current_snapshot` | Dryer Operator Records | Current Records **(meta/blower/footer)** + Hourly Readings **(24 hourly rows)** — see §5.2 |
| `dryer` | `field_change` | Dryer Operator Records | Field Change History |
| `qc_rm` | `current_snapshot` | Quality Control Records | Raw Material – Current Records |
| `qc_rm` | `field_change` | Quality Control Records | Raw Material – Field Change History |
| `qc_ip` | `current_snapshot` | Quality Control Records | In-Process – Current Records |
| `qc_ip` | `field_change` | Quality Control Records | In-Process – Field Change History |
| `qc_fg` | `current_snapshot` | Quality Control Records | Finished Goods – Current Records |
| `qc_fg` | `field_change` | Quality Control Records | Finished Goods – Field Change History |

`record_kind` is set by the trigger: `'dryer'` for both dryer tables; for
`quality_control_records` it is derived from the row's `tab` column
(`'rm'→qc_rm`, `'ip'→qc_ip`, `'fg'→qc_fg`). The trigger also writes a `routing_label`
text column purely as a human-readable eyeball aid; **Apps Script never reads it** and
derives routing solely from the authoritative `record_kind`+`event_type` pair, so there
is no derived-copy drift risk (review finding #9).

### 5.2 Current Records — no duplicate current rows

Each "Current Records" (and "Hourly Readings") tab is keyed by a **key column** written
as the first cell(s) of each row so Apps Script can **upsert**: find the row whose key
tuple matches exactly and overwrite it, else append. The business keys:
- **Dryer Current Records**: `(date, dryer_type)` — one current row per log sheet
  (meta/blower/footer only).
- **Dryer Hourly Readings**: `(date, dryer_type, hour)` — one row per hour.
- **QC Current Records** (each section): **`(date, dryer, batch_no, grade)` for FG**
  (review finding #2 — `grade` is a distinguishing key: the app and the existing
  `qc_activity_draft` upsert key `(dryer, log_date, grade)` both treat grade as
  identifying, so an Export vs OMRI report on the same batch/day/dryer are **distinct
  finalized reports** and must each get their own current row rather than overwriting one
  another); `(date, tested_by)` for RM/IP (they have no dryer/batch/grade). Each key
  component is coalesced to `''` per the empty-key rule below. These come straight from
  the snapshot `payload`.

**Empty / NULL business-key handling (review finding #7).** The FG writer can store
`date`, `dryer`, `batch_no` (and RM/IP `tested_by`) as empty/NULL. The upsert rule is
therefore specified exactly so blank keys never overwrite the wrong row or always append:

1. Apps Script treats a missing/NULL key component as the **literal empty string** `''`
   and requires an **exact tuple match of every component** to count as "the same row".
2. If the business-key tuple is **wholly empty** (every component blank), Apps Script
   falls back to the **`source_pk`** (the base row `id`, always present on the outbox
   event, §2.1) as the current-row key, writing it into a dedicated hidden/leading key
   cell. Because `source_pk` is unique per base INSERT, every snapshot has a
   guaranteed-unique current-row key, so a row is still never silently lost even when all
   business fields are blank. **In practice (review finding #3) the FG `dryer` key
   component is always non-empty** — the FG writer stores `dryer: fgDryer` with a
   `fgDraft.dryer || 'ND1'` default, so the wholly-empty fallback effectively applies only
   to RM/IP once their finalize paths exist, not to FG.

**Snapshot idempotency reconciliation (review finding #1).** The Current-Records upsert is
keyed on the **stable logical business identity** above — FG `(date, dryer, batch_no,
grade)`, RM/IP `(date, tested_by)`, dryer `(date, dryer_type)` — **not** on the physical
INSERT `source_pk`. This is deliberate so that **a re-print / re-save of the same logical
report collapses to one current row** (the second snapshot upserts over the first),
honoring "no duplicate current rows". The `source_pk` fallback in rule 2 is used **only**
when the entire business tuple is empty (so no logical identity exists to key on); it is
the exception, not the normal path. Note this makes the Current-Records projection
intentionally **last-write-wins per logical identity**: two genuinely distinct reports
that happen to share the full identity tuple would collapse to one current row — which is
the correct "latest state per record" behavior — while their individual edits are still
preserved separately in the append-only Field Change History tab. The snapshot `event_id`
(§4) remains keyed per physical INSERT for at-least-once delivery dedup; the Current-Records
*row* identity is the logical business key. These two keys serve different layers (delivery
dedup vs projection identity) and are intentionally different.

This guarantees "latest state per record, no duplicate current rows" for every tab under
all key states.

### 5.3 Snapshot payload column sets (from the field map, inspection §4)

The `current_snapshot.payload` jsonb carries exactly the columns listed in the inspection
field map, by their **DB column / jsonb key** names (so the implementer maps 1:1), plus
the `final_submission_ts` key (§3.1):
- **Dryer** (from `dryer_logs`, §4.1): the payload is split by the two destination tabs
  (review finding #5):
  - **`payload.meta`** → **Dryer Current Records** (one row per `(date, dryer_type)`):
    `date, shift, dryer_type, id_blower_dp, id_blower_mr, fd_blower_dp, fd_blower_mr,
    chamber_dp, chamber_mr` (note: these are the IFBD DP/MR values — UI `ifbd_dp`/
    `ifbd_mr` are stored in DB columns `chamber_dp`/`chamber_mr`, inspection §1.1),
    `fbd_pct_dp, fbd_pct_mr, batch_no, calibration_due, calibration_sensors` (jsonb),
    `total_production, incharge, operator`, and `final_submission_ts`
    (= `dryer_logs.created_at`).
  - **`payload.hours[]`** → **Dryer Hourly Readings** (one row per
    `(date, dryer_type, hour)`): the 24 `log_rows[]` entries, each using the §1.2 keys,
    with the hour taken from the row's TIME_SLOT position (§1.2 lists the 24 chronological
    labels). Apps Script expands this array into 24 upserted rows keyed
    `(date, dryer_type, hour)` — it does **not** flatten them into the single
    Current-Records row.
- **QC RM** (§4.2), **QC IP** (§4.3), **QC FG** (§4.4): the exact `values` jsonb keys and
  meta columns from the field map tables. Values are synced **as stored** — already
  browser-computed results; **Apps Script never recomputes** (inspection §4.5).
- **UPL OMRI dry-sieve and all UPL Pass/Fail status:** only the **raw measured values**
  (`upl_omri_ds_500`, `upl_omri_ds_106`, etc.) are synced, because the PASS/FAIL status is
  **not stored** in `quality_control_records` (inspection §4.5). Apps Script does **not**
  reproduce the status (that would duplicate thresholds that live only in client JS). If a
  status column is later required downstream, the correct fix is upstream persistence of
  the computed status — flagged (§11, item B), not an Apps-Script calculation.

---

## 6. Idempotency + retry, end to end

### 6.1 Enqueue (DB)
Triggers insert outbox rows with `status='pending'`, `on conflict (event_id) do nothing`.
Append-only and crash-safe: committed with the base-table transaction, so an outbox event
exists **iff** the Supabase write committed. The base save never waits on Sheets.

### 6.2 Serve a batch (`sheets-sync-pull` Edge Function)
- Authenticates the caller via shared secret (§7).
- Selects up to N (default 100) rows `where status='pending' or (status='in_progress' and
  locked_at < now() - interval '10 minutes')` ordered by `id` (FIFO), marks them
  `in_progress` with `locked_at=now()` (a single `update … returning` so concurrent polls
  don't double-serve; stale `in_progress` locks older than 10 min are reclaimed →
  recovers from an Apps Script crash mid-batch).
- Returns the rows as JSON. Read-only w.r.t. the base tables; uses service-role client.

### 6.3 Write + dedup (Apps Script)
- For each returned row, skip if its `event_id` is already in the hidden `_SyncState`
  sheet's processed set (second-layer dedup). Otherwise route (§5), upsert (current) or
  append (history), then record `event_id` in `_SyncState`.
- Wraps each row in try/catch; a row that throws is collected as a failure, not fatal to
  the batch.

### 6.4 Acknowledge (`sheets-sync-ack` Edge Function)
- Apps Script POSTs `{ done: [event_id…], failed: [{event_id, error}…] }` (shared secret).
- `done` → `status='done'`, `synced_at=now()`.
- `failed` → `status='failed'` (or back to `'pending'` if `retry_count < 5`),
  `retry_count = retry_count + 1`, `last_error=error`. Rows under the retry cap are
  re-served on the next poll automatically → **retry on failed sync status**. Rows that
  exceed the cap stay `'failed'` for manual inspection (visible via a simple admin query).

### 6.5 Why this is safe to retry
Because `event_id` is deterministic (§4) and both ends dedup on it, re-serving a row
whose Sheets write actually succeeded but whose ack was lost is harmless (Apps Script sees
it in `_SyncState` and skips, then re-acks `done`). **Snapshot replays are additionally
safe independent of `_SyncState`** (review finding #8): a re-served `current_snapshot`
re-writes the Current Records row via the business-key (or `source_pk`-fallback) **upsert**
of §5.2, which is idempotent — writing the same snapshot twice yields the same single
current row, never a duplicate. So even if a snapshot slips past the dedup set, the
Current Records projection is unchanged.

---

## 7. Security

- **No service-role key or privileged credential in any browser/frontend code.** The
  React app is untouched and keeps using only `VITE_SUPABASE_ANON_KEY` (inspection confirms
  the client only ever uses the anon key). The service-role key exists **only** inside the
  two Edge Functions, read from Edge Function secrets via `Deno.env` (same pattern as
  `sms-hook`, which already reads `SUPABASE_SERVICE_ROLE_KEY` server-side).
- **Shared-secret authentication Apps Script ↔ Edge Function.** Both Edge Functions
  require a header `x-sheets-sync-secret: <SHEETS_SYNC_SECRET>` and compare it to the
  `SHEETS_SYNC_SECRET` Edge Function secret using a constant-time compare; mismatch → 401.
  Apps Script sends the same secret from Script Properties. This is a signature/shared-
  secret validation equivalent in spirit to the `standardwebhooks` check `sms-hook` does,
  but simpler because the caller is our own Apps Script, not Supabase Auth. (A full HMAC
  signature over the body is an available upgrade; the shared-secret header is the
  smallest-safe choice for a pull-only, service-to-service call over HTTPS and is chosen
  for v1. Documented.)
- **Secret locations (stated explicitly):**
  - Supabase **Edge Function secrets**: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
    `SHEETS_SYNC_SECRET`.
  - Google Apps Script **Script Properties**: `SHEETS_SYNC_SECRET`, `PULL_URL`,
    `ACK_URL`, `SPREADSHEET_ID_DRYER`, `SPREADSHEET_ID_QC`.
  - Local `.env` (dev only): the existing `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`
    — unchanged, no new frontend secret added.
  - **Not used:** Supabase Vault and `pg_net` (no DB-side outbound HTTP, so no DB-stored
    secret is needed) — this keeps the DB free of credentials and avoids enabling an
    extension.

RLS impact: the new `sheets_sync_outbox` has RLS enabled with **no anon/authenticated
policy** (deny-by-default to the browser; §2.1). The four existing data tables' RLS is
**not modified** — their permissive policies stay exactly as inspected. The
`SECURITY DEFINER` trigger functions insert into the outbox as the function owner,
independent of the caller's role, so the existing `anon`/`authenticated` write paths on
the data tables keep working unchanged. Every `SECURITY DEFINER` function **pins its
`search_path`** (`set search_path = public, pg_temp`, review finding #5): because
`SECURITY DEFINER` runs with the owner's privileges, an unpinned, caller-controllable
`search_path` would be a privilege-escalation vector (an attacker-shadowed object could be
resolved ahead of the intended one). Pinning closes that footgun while still letting the
functions reference the `public` data tables and the outbox unqualified. (Note the
pre-existing latent gap — `dryer_logs` has no `authenticated` RLS policy, inspection §6.5
— is **not** touched here; flagged in §11, item C.)

---

## 8. What is preserved exactly (no behavior change)

All of the following are **read-only observed** by triggers and are not modified:

- Dryer per-hour 💾 Save buttons (UPSERT to `dryer_hourly_draft`) and the final
  **"Save Log Sheet"** permanent INSERT to `dryer_logs`; the draft-vs-finalized
  distinction (drafts are never marked finalized).
- The three QC sections' Save / Print / Download / submission workflows, including the
  FG `handlePrint` guard, the in-flight/double-submit guards, and the FG live
  `qc_activity_draft` push; draft-vs-final distinction intact.
- Production → Activity live Dryer display, read-only permissions, UPL OMRI hourly
  dry-sieve calc + status, all calculated results/status, QC Finished Goods
  relationships, and batch/date/dryer/hour relationships — **none** are recomputed; the
  sync carries only values Supabase already provides (inspection §4.5).
- Roles and RLS on the data tables.

The field-name remap (`ifbd_dp/ifbd_mr` → DB `chamber_dp/chamber_mr`) is honored by
reading the DB column names (§5.3), so Sheets show the correct IFBD values.

---

## 9. Where the new SQL lives + manual-vs-CLI split

**Convention (from the inspection report §0/§9 and the existing migration files):**
migrations are plain SQL files in `supabase/migrations/`, numbered `001…020`
(008/009/019 absent), **run by hand in the Supabase SQL Editor** — there is no automated
CLI migration tool in this project. (`supabase/README.md` documents the SQL-Editor
copy-paste workflow and the 001/002 run order, but it does **not** itself document the
`001…020` numbering rule or the hand-run-every-migration rule — those facts come from the
migration files and the inspection report, review finding #10.)

**Decision:** follow the existing convention — add **new numbered migration files** in
`supabase/migrations/`, continuing the sequence without renumbering anything:
- `021_sheets_sync_outbox.sql` — the outbox table, indexes, RLS (enable, no policies).
- `022_sheets_sync_triggers.sql` — the `SECURITY DEFINER` trigger functions and the
  AFTER INSERT/UPDATE triggers on `dryer_logs`, `dryer_hourly_draft`,
  `quality_control_records` (and, if later enabled, `qc_activity_draft`).

A dedicated `supabase/google_sheets/` directory is **not** used for the SQL, because the
project has exactly one established place for SQL (`supabase/migrations/`, hand-run) and
splitting SQL across two conventions would be surprising and error-prone. The
**Apps Script** source and the **Edge Functions** are the non-SQL artifacts; they live
outside migrations:
- Edge Functions: `supabase/functions/sheets-sync-pull/index.ts` and
  `supabase/functions/sheets-sync-ack/index.ts` (alongside the existing `sms-hook/`).
- Apps Script: `supabase/google_sheets/apps-script/Code.gs` + `appsscript.json` (this is
  where the `google_sheets/` directory **is** used — for the Google-side worker code and
  a short deploy README, not for SQL). This keeps all Sheets-sync artifacts discoverable
  without overloading the migrations convention.

**Manual (SQL Editor) vs CLI — no object applied by both:**
- **Manual, SQL Editor only:** `021_*.sql` and `022_*.sql` (matches every existing
  migration; the project has no CLI migration runner). These create the outbox + triggers.
- **CLI only:** the Edge Function deploy (`supabase functions deploy sheets-sync-pull`
  and `… sheets-sync-ack`) and secret set (`supabase secrets set …`). Edge Functions are
  code artifacts, never applied via the SQL Editor.
- **Google side (neither SQL Editor nor Supabase CLI):** Apps Script is pasted into the
  Apps Script editor / pushed via `clasp`, deployed as a Web App, Script Properties set
  there.

No SQL object is created in two places; no existing migration is renumbered; nothing drops
or recreates an existing production table (021 uses `create table if not exists`; 022
guards functions/triggers with `create or replace function` and `drop trigger if exists …;
create trigger …`, which only replaces the sync objects, never the data tables).

**Apply order — `021` strictly before `022` (review finding #4).** The outbox table
(`021`) must exist before the triggers (`022`) are created, because the trigger functions
`insert into sheets_sync_outbox`. The hand-run SQL-Editor workflow applies files in
numeric order, so `021` → `022` is the natural order; the deploy README (§13) states it
explicitly as a checklist step. As a belt-and-suspenders guard the trigger body's
`when others` handler (§10) catches a missing-table error and degrades to a warning, so
even an out-of-order apply cannot abort an operator's save — it would only mean no outbox
row is written until `021` is applied. Re-running `021` after `022` is safe
(`create table if not exists` is a no-op) and does not drop accumulated pending work.

---

## 10. Error handling (per operation)

| Operation | Failure condition | Recoverable? | Caller receives | Logged? |
|---|---|---|---|---|
| Trigger inserts outbox row | duplicate `event_id` | yes (expected) | `on conflict do nothing` — silent no-op | no (normal) |
| Trigger body raises | unexpected SQL error in trigger | **must not** abort the user's save | trigger is wrapped so a sync-side error cannot roll back the base write (see below) | `raise warning` captured in Postgres logs |
| `sheets-sync-pull` auth | wrong/absent shared secret | n/a | HTTP 401 JSON `{error}` | `console.error` (no secret value) |
| `sheets-sync-pull` DB read | transient DB error | yes | HTTP 500; Apps Script retries next tick | `console.error` |
| Apps Script → pull | network/5xx/timeout | yes | Apps Script aborts this tick, rows stay `pending`/reclaimable | Apps Script `Logger`/execution log |
| Apps Script row write | bad routing / Sheets quota / API error | yes | row reported in `failed[]`, re-served under retry cap | `_SyncState` error note + ack `last_error` |
| `sheets-sync-ack` auth | wrong secret | n/a | HTTP 401 | `console.error` |
| `sheets-sync-ack` update | row not found / DB error | yes | HTTP 500; unacked rows reclaimed after lock timeout | `console.error` |
| Retry cap exceeded | `retry_count ≥ 5` | manual | row stays `status='failed'`, surfaced by admin query | retained in `last_error` |

**Critical invariant — the sync must never block or fail a Supabase save.** The task
requires that Sheets never become the source of, or block, a Supabase save. Trigger
functions therefore (a) do only a cheap local INSERT into the outbox (no network, no
`pg_net`), and (b) are written defensively: the entire body is wrapped in a
`begin … exception when others then raise warning … end` block, and **the function
returns `NEW` on both the normal and the exception path** so an `AFTER` trigger can never
fall through and re-raise (review finding #4). Every such function is `SECURITY DEFINER`
with a **pinned `search_path`** (review finding #5) to close the privilege-escalation
footgun. The exact skeleton (the one every trigger function in `022` follows):

```sql
create or replace function tg_sheets_sync_<tbl>()
  returns trigger
  language plpgsql
  security definer
  set search_path = public, pg_temp   -- pinned: no mutable search_path (finding #5)
as $$
declare
  -- v_prev, v_key, v_new, v_old, v_entry_ts, v_source_pk ... as needed per table
begin
  begin
    -- diff per §3.2 (allow-list loop) + insert into sheets_sync_outbox
    --   ... on conflict (event_id) do nothing;
    -- source_pk is always NEW.id::text (finding #6)
  exception when others then
    -- a bug here (incl. a missing outbox table, a not-null violation, anything)
    -- degrades to a warning; it NEVER rolls back the operator's base write.
    raise warning 'sheets_sync trigger %: %', TG_TABLE_NAME, sqlerrm;
  end;
  return NEW;   -- AFTER trigger: always return NEW, including after the exception block
end;
$$;
```

This is the single most important failure-mode guard and its enforcement lives in the
**trigger layer** (the DB), because that is the only layer in the transaction with the
base write. Because the handler is `when others` and the function unconditionally reaches
`return NEW;`, even a pathological case — e.g. the `insert … on conflict` statement itself
failing because `021` had not been applied before `022`'s triggers fired, or a not-null
violation on an outbox column — degrades to a logged warning rather than aborting the save.
(The apply-order that prevents that case in the first place is stated in §9.)

### 10.1 Input validation per external input

- **Shared secret header** (both Edge Functions): required, string, exact constant-time
  match; on failure → 401, no processing.
- **Batch size** (`?limit=` on pull): optional int, clamped to 1..500, default 100;
  invalid → default. Prevents an abusive/huge fetch.
- **Ack body**: required JSON with `done` (array of strings) and/or `failed` (array of
  `{event_id:string, error:string}`); each `event_id` validated as a non-empty string and
  matched against existing outbox rows; unknown ids are ignored (not an error) so a
  double-ack is harmless. `error` truncated to 1000 chars before storing in `last_error`.
- **Spreadsheet IDs / URLs** (Apps Script): read from Script Properties; if a required
  property is missing, Apps Script aborts the tick with a logged error and makes no
  partial writes (fail-closed).
- **Field values from jsonb**: never type-coerced — written to Sheets as text exactly as
  stored (inspection §6.7, §4.5), so operator-entered strings are preserved verbatim.

### 10.2 Invariant ownership

- **"Base save never blocked by sync"** → owned by the **trigger layer** (defensive
  exception handling; local-only insert). Why: only the DB trigger shares the base write's
  transaction.
- **"At-most-once write per event"** → owned jointly by the **outbox `event_id` UNIQUE
  constraint** (DB) and the **Apps Script `_SyncState` dedup** (worker). Why: belt-and-
  suspenders across the two independent systems that can each replay.
- **"No duplicate current rows"** → owned by the **Apps Script upsert-by-business-key**
  on the Current Records tabs (§5.2). Why: Sheets is where the "current" projection lives.
- **"Sections never mixed"** → owned by the **routing table** (§5.1), driven by DB-set
  `record_kind`. Why: the discriminator is known authoritatively at enqueue time.

---

## 11. Testability

- **Unit-testable (DB):** the trigger diff logic. Insert a `dryer_hourly_draft` row, then
  UPDATE one key in `values`, and assert exactly one `field_change` outbox row with the
  right `change_class`, `field_path`, `old_value`/`new_value`, and a non-null
  `field_entry_ts` (entry) / `field_update_ts` (update). Repeatable in a scratch Supabase
  project / SQL Editor; no external services.
- **Unit-testable (Edge Functions):** pure request handlers — feed a fake request with/
  without the secret and assert 200/401; feed an ack body and assert the status/retry
  transitions. Deno test, same as any `sms-hook`-style function.
- **Integration-testable:** full loop in a staging Supabase + a test spreadsheet — perform
  a real per-hour Save and a real FG Print/Download, run the Apps Script tick, and assert
  the Current Records upsert (no duplicate) and the Field Change History append. Also test
  idempotency by re-serving a batch (assert no duplicate Sheet rows) and retry by forcing
  a Sheets error (assert `retry_count` increments and the row re-serves then succeeds).
- The design is deliberately testable because each boundary (enqueue, serve, write, ack)
  is a separate, observable artifact with a deterministic key; nothing is hidden inside a
  fire-and-forget webhook.

---

## 12. Flagged predecessors / out-of-scope items (for the planner)

These are documented, not silently dropped:

- **A. RM/IP have no server-side save (inspection §6.1).** Required predecessor for RM/IP
  data to appear in Sheets: add a client finalize path in `QualityCheck.jsx` that
  `insert`s a `tab='rm'` / `tab='ip'` row (mirroring the FG writer). The sync side (outbox,
  triggers, routing, four RM/IP tabs) is built now and will light up automatically once
  those rows start being written. Not implemented in this sync step.
- **B. UPL Pass/Fail + UPL OMRI dry-sieve status not stored (inspection §4.5).** If a
  downstream status column is required, persist the browser-computed status into
  `quality_control_records.values` on save (an upstream client change). Apps Script must
  not recompute. Not implemented here.
- **C. `dryer_logs` has no `authenticated` RLS policy (inspection §6.5).** Latent,
  unrelated to Sheets; the new trigger is `SECURITY DEFINER` so it is unaffected. Flagged
  for the implementer; not changed in this step.
- **D. `qc_activity_draft` live FG feed** is intentionally not synced in v1 (§3.2). Can be
  added later as a separate "FG Live Feed" tab without schema change.

---

## 13. Concrete artifact list (for planner + coder)

New files (all local, uncommitted — no push/PR/commit per the global constraint):
- `supabase/migrations/021_sheets_sync_outbox.sql` — outbox table + indexes + RLS.
- `supabase/migrations/022_sheets_sync_triggers.sql` — `SECURITY DEFINER` trigger
  functions + AFTER INSERT/UPDATE triggers on `dryer_logs`, `dryer_hourly_draft`,
  `quality_control_records`.
- `supabase/functions/sheets-sync-pull/index.ts` — serve a locked batch (service role +
  shared secret).
- `supabase/functions/sheets-sync-ack/index.ts` — mark done/failed, bump retry.
- `supabase/google_sheets/apps-script/Code.gs` — time-driven pull → route → upsert/append
  → ack, with `_SyncState` dedup.
- `supabase/google_sheets/apps-script/appsscript.json` — Apps Script manifest.
- `supabase/google_sheets/README.md` — deploy steps + Script Property / secret checklist +
  the manual-vs-CLI split (§9).

Unchanged (must stay untouched): all `src/**` frontend code, the four data-table
migrations (003/006/018/020), `sms-hook`, and the existing RLS on the data tables.

---

## 14. Open decisions resolved (smallest-safe, documented)

1. Outbox (polling) over pushed row-webhook — §2 (no `pg_net` dependency; durable/retriable).
2. Dryer history from `dryer_hourly_draft`; Dryer current + final-submission ts from
   `dryer_logs` — §3.2 (avoids double-counting the 24 hourly fields).
3. QC history by diffing against the previous same-identity `quality_control_records` row —
   §3.2 (real history despite append-only INSERTs).
4. `qc_activity_draft` not synced in v1 — §3.2/§12.D.
5. Shared-secret header (not full HMAC) for the service-to-service pull — §7.
6. New numbered migrations in `supabase/migrations/`; Apps Script + Edge Functions outside
   migrations; `google_sheets/` holds Google-side code only, not SQL — §9.
7. RM/IP sync infra built now, data pending an upstream save path — §3.3/§12.A.

---

## 15. Responses to the design review (`gsheets-design-review.json`)

This revision addresses **every** finding in the review. Verdict was CHANGES_REQUESTED
(3 HIGH, 5 MEDIUM, 4 NIT). All twelve are **addressed** (none backlogged, none ignored);
each change stays within the original requirements (one-way Supabase→Sheets, Supabase
authoritative, never blocking a save, recoverable/retriable, five distinct timestamps,
two spreadsheets with the specified tabs, idempotency+retry, security, preserve-exactly).

1. **HIGH #1 — five timestamps, not four (§3.1).** ADDRESSED. Section renamed to
   "The five distinct timestamps"; added an explicit map of each kind to a concrete store
   and stated that `record_ts` and `final_submission` are two different values —
   `final_submission` now lives in its own `payload.final_submission_ts` key (sourced from
   `created_at`), never reusing the `record_ts` column.

2. **HIGH #2 — `event_id` embedded `now()` (§4).** ADDRESSED. The field-change hash now
   keys on `source_table|source_pk|field_path|change_class|old_value|new_value|record_ts`
   where `record_ts` is the base row's monotonic `updated_at`/`created_at`/`last_saved_at`
   — no `now()`, no `field_entry_ts`/`field_update_ts`. The idempotency claim was reworded
   to "stable under replay across invocations." `field_entry_ts`/`field_update_ts` stay as
   plain data columns.

3. **HIGH #3 — carry-forward lookup unspecified/infeasible (§3.2).** ADDRESSED via option
   (a): the update trigger now runs an explicit `select … from sheets_sync_outbox where
   source_table/source_pk/field_path and change_class='entry' order by id limit 1` to read
   the prior entry ts, backed by a new index `(source_table, source_pk, field_path,
   change_class)` (added to §2.1). NULL result ⇒ `field_entry_ts` NULL (never fabricated).

4. **MEDIUM #4 — QC identity NULL grouping (§3.2).** ADDRESSED. Identity redefined
   NULL-safe over `values` keys: `(tab, coalesce(values->>'dryer',''),
   coalesce(values->>'batch_no',''), coalesce(values->>'date', date::text, ''))`, matched
   with the same coalesce expressions; all-empty ⇒ a documented singleton identity per tab.

5. **MEDIUM #5 — Dryer Current Records one-row-vs-24 (§5.2/§5.3).** ADDRESSED. Added a
   dedicated **"Hourly Readings"** tab keyed `(date, dryer_type, hour)`; Current Records
   now holds one row per `(date, dryer_type)` with meta/blower/footer only. §5 tab list,
   §5.1 routing table, and §5.3 payload split (`payload.meta` / `payload.hours[]`) updated.

6. **MEDIUM #6 — `field_path` grammar mixing (§2.1/§3.2).** ADDRESSED. One grammar fixed:
   `values.<key>` from the actual source shape; the Dryer hour is carried on a new outbox
   `hour` column (from the draft row's `hour`), not encoded as a `log_rows[..]` index. The
   misleading `log_rows[08:00].temp_inlet` example removed.

7. **MEDIUM #7 — empty/NULL business-key upsert (§5.2).** ADDRESSED. Specified: empty
   components treated as literal `''` with exact-tuple match; wholly-empty key falls back
   to `source_pk` (base row id, already on the event) as the current-row key, guaranteeing
   no duplicate current rows.

8. **MEDIUM #8 — snapshot hash/dedup story (§4/§6).** ADDRESSED. Dropped `record_ts` from
   the snapshot hash (`source_pk` + `'snapshot'` is already unique); added a sentence in
   §6.5 that snapshot replays are safe because the Current Records write is an idempotent
   business-key/`source_pk` upsert, independent of `_SyncState`.

9. **NIT #9 — `routing_target` drift (§2.1/§5.1).** ADDRESSED. Replaced the derived
   `routing_target` jsonb with a `routing_label` text column that is a human-readable label
   only and is **never read by code**; Apps Script derives routing solely from
   `record_kind`+`event_type`.

10. **NIT #10 — README citation (§9).** ADDRESSED. Numbering/hand-run convention now
    attributed to the inspection report §0/§9 and the migration files; clarified that
    README only documents the SQL-Editor workflow and 001/002 order.

11. **NIT #11 — direct-final-save history gap (§3.2).** ADDRESSED. Added a sentence
    confirming that a log finalized without any per-hour saves produces a current snapshot
    but no field-change history — intended v1 behavior, with the upstream fix flagged.

12. **NIT #12 — Edge Function style-match looseness (§1/§7).** ADDRESSED. Clarified that
    pull/ack reuse `sms-hook`'s **structure** (`env()` helper, `Deno.serve`, service-role
    `createClient`) but return conventional HTTP status codes (200/401/500), unlike the
    Auth-hook's 200-wrapped error body.

---

## 16. Responses to the second design review (`gsheets-design-review.json`, iteration 2)

The second independent review returned **CHANGES_REQUESTED** with 6 findings (4 MEDIUM,
2 NIT) and **no HIGH**; it confirmed the architecture is sound and the 12 prior items were
closed. All six new findings are **addressed** (none backlogged, none ignored); each change
is a specification tightening that stays within the original requirements (never blocking a
save, one event per actual field change, five distinct timestamps, idempotency+retry,
security/RLS, preserve-exactly).

1. **MEDIUM #1 — meta-key noise in QC field-change history (§3.2.0, §3.2, §5.3).**
   ADDRESSED. Added **§3.2.0 "Measurement-key allow-list per record kind"** listing the
   exact allow-listed measurement keys for `qc_fg` (Core WDG + UPL Export + UPL OMRI, from
   inspection §4.4), `qc_rm` (§4.2), `qc_ip` (§4.3), and Dryer (§1.2), and the explicit
   exclusion set `date, tested_by, shift, batch_no, time, brand, product, grade, dryer`
   (plus the display-only `timestamp` / client-only `saved` for Dryer). The diff loop now
   iterates `foreach k in array <allow_list>`, never `jsonb_object_keys`, so meta/identity
   edits never emit `field_change` events — the "one event per actual field change"
   guarantee holds. Excluded meta still flows into the Current Records snapshot payload.

2. **MEDIUM #2 — QC jsonb diff mechanism under-specified (§3.2).** ADDRESSED. Added the
   **explicit QC trigger body**: the `select … into v_prev` NULL-safe previous-identity
   lookup (`coalesce` tuple, `q.id <> NEW.id`, `order by created_at desc limit 1`), the
   `foreach v_key in array <allow-list>` loop, the single consistent
   `nullif(trim(NEW.values->>k),'')` empty-predicate, and the entry-vs-update
   classification with `field_entry_ts` carry-forward. The Dryer `dryer_hourly_draft` diff
   was likewise expanded to show its INSERT/UPDATE rules use the same allow-list and
   predicate, so both paths are specified identically.

3. **MEDIUM #3 — `source_pk` semantics per dryer path (§2.1, §3.2).** ADDRESSED. §2.1 now
   states which id populates `source_pk` per `source_table`: `dryer_hourly_draft` → draft
   row id (stable per `(dryer_type,log_date,hour)`), `dryer_logs` → log row id,
   `quality_control_records` → that row id — different id spaces disambiguated by
   `source_table`. §3.2 adds a paragraph showing the carry-forward is therefore implicitly
   scoped to exactly one `(dryer_type,log_date,hour)` draft row and never bleeds across
   hours/days.

4. **MEDIUM #4 — trigger must `return NEW`; 021-before-022 apply-order (§9, §10).**
   ADDRESSED. §10 now gives the full trigger-function skeleton with the inner
   `begin … exception when others then raise warning … end` block **and an unconditional
   `return NEW;` after it** (on both normal and exception paths), so an AFTER trigger can
   never fall through and re-raise. §9 adds an explicit "`021` strictly before `022`"
   apply-order note (numeric SQL-Editor order + README checklist step), with the
   `when others` handler as a belt-and-suspenders guard so even an out-of-order apply only
   suppresses the outbox row, never aborting the operator's save.

5. **NIT #5 — `search_path` not pinned on `SECURITY DEFINER` functions (§3, §7, §10).**
   ADDRESSED. The §10 skeleton declares `set search_path = public, pg_temp` on the
   function; §7 explains the privilege-escalation rationale next to the RLS story; §2.1 and
   §3.2 references were updated to note the pinned `search_path`.

6. **NIT #6 — `source_pk` text vs uuid cast rule (§2.1, §3.2).** ADDRESSED. §2.1 states
   `source_pk` is **always written and compared as `NEW.id::text`**; the §3.2 carry-forward
   query and the skeleton comment both show the `NEW.id::text` cast, so no `uuid = text`
   comparison is ever emitted.

---

## 17. Responses to the third design review (`gsheets-design-review.json`, iteration 3)

The third independent review returned **CHANGES_REQUESTED** with 6 findings (2 MEDIUM,
4 NIT) and **no HIGH**; it again confirmed the architecture is sound and verified every
system claim against the real migrations, `DryerSection.jsx`, `QualityCheck.jsx`, and
`sms-hook`. The design loop reached its iteration budget after this review, so these final
two MEDIUMs were resolved directly in the design doc by the orchestrator before handing to
planning. All six are **addressed** (none backlogged); each is a specification tightening
within the original requirements (no duplicate current rows, Supabase authoritative,
preserve-exactly, idempotency).

1. **MEDIUM #1 — snapshot `event_id`-vs-current-row-identity contradiction (§4, §5.2,
   §5.3, §6.5).** ADDRESSED. Clarified the two keys live at **different layers** and are
   intentionally different: the per-INSERT snapshot `event_id` (§4) is the
   **delivery-dedup** key (same physical outbox snapshot written to Sheets at most once),
   while the **Current-Records *row* identity** is the **stable logical business key** of
   §5.2 — FG `(date, dryer, batch_no, grade)`, RM/IP `(date, tested_by)`, dryer
   `(date, dryer_type)`. "No duplicate current rows" is delivered by the §5.2 logical-key
   **upsert**, so a re-print (a new physical INSERT, new snapshot `event_id`) upserts over
   the existing current row instead of appending. §4 and §5.2 were both reworded to state
   this split explicitly and to note the projection is intentionally last-write-wins per
   logical identity (individual edits still preserved in Field Change History). The
   `source_pk` fallback is now explicitly the **exception path**, used only when the whole
   business tuple is empty.

2. **MEDIUM #2 — FG Current-Records key omitted `grade` (§5.2, §5.3).** ADDRESSED. The FG
   Current-Records business key is now **`(date, dryer, batch_no, grade)`** (was
   `(date, dryer, batch_no)`), each component coalesced to `''`. Rationale added inline:
   the app and the existing `qc_activity_draft` upsert key `(dryer, log_date, grade)` both
   treat `grade` as distinguishing, so an Export vs OMRI report on the same batch/day/dryer
   are distinct finalized reports that must each keep their own current row rather than
   overwrite one another. `grade` is already carried in the FG snapshot payload meta set
   (§3.2.0 lists `grade: uplGrade`), so §5.3 needs no new field — only the key tuple
   widened.

3. **NIT #3 — wholly-empty FG fallback framed as a live FG risk (§5.2).** ADDRESSED. §5.2
   now notes the FG `dryer` key component is always non-empty (`fgDraft.dryer || 'ND1'`),
   so the wholly-empty `source_pk` fallback applies in practice only to RM/IP once their
   finalize paths exist, not to FG; the mechanism is kept, the framing corrected.

4. **NIT #4 — QC `field_entry_ts` carry-forward inert under append-only (§3.2).**
   ACKNOWLEDGED as a documentation precision for the coder: because each QC save is a fresh
   physical INSERT with a new `id`, the §3.2 carry-forward keyed on `source_pk = NEW.id::text`
   will typically find no prior `entry` row and so QC `update` events are expected to carry
   `field_entry_ts = NULL`; the authoritative original entry time remains the original
   `entry` event row in the Field Change History tab (append-only, never lost). This matches
   the §3.5 "never fabricate entry times" rule. The coder should treat a NULL
   `field_entry_ts` on a QC update as correct, not a bug. (No design change required; the
   append-only history already preserves the entry event.)

5. **NIT #5 — `ip_mill_rows` canonical serialization (§3.2.0).** ACKNOWLEDGED and deferred
   to the IP finalize predecessor (§12.A): since RM/IP do not write to the DB today,
   `ip_mill_rows` emits no events yet. When IP goes live, compare and store `ip_mill_rows`
   as canonical `jsonb` (stable key order) rather than raw text so re-serialized-but-equal
   arrays don't produce spurious diffs or unstable `event_id` hashes. Flagged for the coder
   to pin down at that time; no v1 code depends on it.

6. **NIT #6 — §9 overstated the out-of-order-apply guarantee.** ADDRESSED. The real rule
   remains "**apply `021` strictly before `022`**" (§9); the `when others` handler is
   described as a **best-effort secondary guard** that relies on plpgsql deferred name
   resolution to degrade a missing-outbox-table error to a logged warning, **not** a
   guarantee that out-of-order apply is fully supported. §9/§10 wording already frames it
   as belt-and-suspenders; this reiterates it is not a substitute for the apply order.

**Status after this revision:** both MEDIUMs resolved in place; the four NITs are either
resolved or explicitly acknowledged with a documented v1 stance (none affect the v1 code
paths, which cover Dryer + QC FG — RM/IP infra is built but dormant pending the §12.A
predecessor). The design is considered final and ready for planning + implementation.
