# Google Sheets Sync — Design Review (iteration 3)

Reviewer: independent design-review subagent, reading the design cold against the
inspection/field-mapping report **and the actual repository source** (not taking the
design's word for any claim). Scope: `.agents/tasks/gsheets-design.md` reviewed against
`.agents/tasks/gsheets-inspection-mapping.md`, `supabase/migrations/*`,
`supabase/functions/sms-hook/index.ts`, `src/components/DryerSection.jsx`, and
`src/components/QualityCheck/QualityCheck.jsx`.

This is the third design iteration. §15 closes 12 findings from review 1 and §16 closes 6
findings from review 2. I re-verified the resolutions against source rather than trusting
the "ADDRESSED" labels. Most hold up. The findings below are what remains.

Repository root: `c:\Users\tokek\Nashik JSCI\shakti-synergetics`. Global constraint
honored by this review: no push/PR/commit/worktree, no builds or test suites run.

---

## Verdict inputs

Findings by severity: **HIGH: 0, MEDIUM: 2, NIT: 4.**
Because MEDIUM count > 0, the mechanical verdict is **CHANGES_REQUESTED**.

---

## Findings

### 1. MEDIUM — `event_id` is not stable across re-prints of the same FG report, defeating snapshot idempotency for the real duplicate case

**Where:** §4 (Current snapshot event: `md5(source_table || '|' || source_pk || '|' || 'snapshot')`), with §2.1 defining `source_pk = NEW.id::text`, and §6.5.

**Problem.** The snapshot `event_id` is keyed on `source_pk`, which is the base row's
`id` (a fresh `gen_random_uuid()` on every INSERT — verified in migration 006 and the
`handlePrint` INSERT in `QualityCheck.jsx`, which never supplies an id). The inspection
report (§6.4) and the design itself (§2, point 4; §3.2) establish that FG Print/Download
and dryer "Save Log Sheet" are **append-only INSERTs with no natural key**, so re-printing
the same report, or printing both dryers, produces **multiple rows with distinct ids**.
Each distinct id yields a distinct snapshot `event_id`, so the DB-level
`on conflict (event_id) do nothing` dedup and the Apps Script `_SyncState` dedup both
treat a re-print as a brand-new snapshot event.

The design leans on this being "fine" because §5.2/§6.5 say the Current Records write is a
business-key upsert, so a duplicate snapshot overwrites the same current row. But that
safety net only works when the **business key is non-empty**. §5.2 item 2 specifies that a
**wholly-empty business key falls back to `source_pk`** as the current-row key. For such a
record, two re-prints have two different `source_pk` fallback keys and therefore create
**two current rows** — the exact "no duplicate current rows" guarantee the design claims.
So the snapshot idempotency story has a hole precisely in the empty-key case the design
went to trouble to handle elsewhere.

**Concrete fix.** Either (a) key the snapshot `event_id` and the Current-Records upsert on
the **same stable logical identity** used for QC field-change grouping
(`(tab, coalesce(dryer,''), coalesce(batch_no,''), coalesce(date,''))` for QC;
`(date, dryer_type)` for dryer) rather than on `source_pk`, so re-prints of the same
logical report collapse to one `event_id` and one current row; or (b) explicitly state and
accept that each INSERT is intended to be its own snapshot event and that the empty-key
fallback **by design** yields one current row per physical INSERT (i.e. re-prints
accumulate), and reconcile that with the "no duplicate current rows" wording in §5, §5.2,
and §10.2 so the two sections stop contradicting each other. Pick one; today §4/§5.2 (a)
and §5/§10.2 (b) disagree.

### 2. MEDIUM — Current-Records business key `(date, dryer, batch_no)` is not unique per logical FG report, so distinct reports collide / overwrite

**Where:** §5.2 ("QC Current Records (each section): `(date, dryer, batch_no)` for FG").

**Problem.** Verified in `QualityCheck.jsx` `handlePrint`: a single FG report row also
carries `grade` (`uplGrade`), `product` (`fgSelected`), `time`, and `brand` inside
`values`, and the live-feed upsert key in `qc_activity_draft` is
`(dryer, log_date, grade)` (migration 020, inspection §1.5) — i.e. **grade is part of what
distinguishes one FG report from another**. Two FG reports for the same `(date, dryer,
batch_no)` but different `grade` (e.g. a Normal run and an OMRI run, or Export vs OMRI on
the same batch/day/dryer) have the **same** `(date, dryer, batch_no)` Current-Records key.
Under the §5.2 upsert rule the second overwrites the first, so one of the two finalized
reports **silently disappears** from the Finished Goods Current Records tab even though
both are legitimately distinct records in Supabase. This is a data-loss-in-the-mirror bug,
not a cosmetic one.

**Concrete fix.** Include `grade` (and arguably `product`) in the FG Current-Records
business key: `(date, dryer, batch_no, grade)` (components coalesced to `''` per the §5.2
empty rule). Mirror the same change wherever the FG current-row key is referenced (§5.2,
and the snapshot payload key cells in §5.3). If the intent really is "latest finalized
report per `(date, dryer, batch_no)` regardless of grade", state that explicitly and
justify it against the fact that the app distinguishes grades — but given the field map
treats UPL Export and UPL OMRI as separate tabs, collapsing grades in Current Records is
almost certainly wrong.

### 3. NIT — "wholly-empty business key" fallback for FG can essentially never trigger on the stated components, so the §5.2 rationale is misleading

**Where:** §5.2 item 2 and §3.2 (QC singleton-identity discussion).

**Problem.** Verified in `QualityCheck.jsx`: `fgDryer = fgDraft.dryer || 'ND1'` and the
saved row sets `values.dryer: fgDryer` **without** a `|| null` fallback (unlike `date`,
`batch_no`, etc.). So `values.dryer` is always a non-empty string (`'ND1'`/`'ND2'`) for FG.
The FG Current-Records business key `(date, dryer, batch_no)` therefore can never be
*wholly* empty — the `dryer` component is always populated. The design's elaborate
"wholly-empty → fall back to `source_pk`" branch (and the "singleton identity per tab"
discussion in §3.2) is effectively dead code for FG. It can still matter for RM/IP
(which have no dryer and are not yet written), so the mechanism isn't wrong — but §5.2/§3.2
present the all-empty case as a live FG risk, which overstates it and could mislead the
implementer about what to test.

**Concrete fix.** Add one sentence noting that for FG the `dryer` key component is always
present (`fgDraft.dryer || 'ND1'`, stored without null-coalescing), so the all-empty
fallback applies in practice only to RM/IP once those finalize paths exist. Keep the
mechanism; correct the framing.

### 4. NIT — `field_entry_ts` carry-forward can attach the entry time from a *different physical record* for QC, which the design does not acknowledge

**Where:** §3.2 ("Carry-forward is implicitly scoped correctly per path") and the QC
trigger body.

**Problem.** For dryer the carry-forward is correctly scoped because
`source_pk = draft row id` is stable per `(dryer_type, log_date, hour)` across UPSERTs. For
QC the design is self-contradictory about scope: the carry-forward query (§3.2) keys on
`source_pk = NEW.id::text`, but each QC INSERT has a **fresh** `id`, so an `update` event's
carry-forward lookup `where source_pk = NEW.id::text and change_class='entry'` will find
**no prior entry row for this id** (the entry row, if any, was emitted under the *previous*
record's id). Result: QC `update` events will almost always carry `field_entry_ts = NULL`
even when a real earlier entry exists under the previous-identity row. The design's own
§3.2 text says the previous-identity row drives `v_old`, while `source_pk` labels "the
event's own row" — but then the carry-forward keyed on `source_pk` cannot reach the entry
timestamp that lives under the previous identity's id. So the carry-forward is effectively
inert for QC.

This may be acceptable (the append-only Field Change History still preserves the original
entry row, as §3.2 notes), but the design presents QC carry-forward as functional when it
is not.

**Concrete fix.** State explicitly that for QC the `field_entry_ts` carry-forward on an
`update` is expected to resolve to NULL in the append-only model (because entry rows live
under a different physical id), and that the authoritative entry timestamp is the original
`entry` event row in the Field Change History tab — not a value carried onto later update
events. Alternatively, if a populated `field_entry_ts` on QC updates is actually required,
key the carry-forward on the **logical identity tuple** (joined back through the outbox
rows for the same `(tab, dryer, batch_no, date)`), not on `source_pk`.

### 5. NIT — `ip_mill_rows` whole-array field-change emission can produce a bursty / noisy single event and its `old_value`/`new_value` are unspecified

**Where:** §3.2.0 (`qc_ip` allow-list: "`ip_mill_rows` handled as a whole-value jsonb
field — one `field_change` on any change to the array").

**Problem.** The design says any change to the `ip_mill_rows` array emits one
`field_change`, but does not specify what goes into `old_value`/`new_value` for a jsonb
array (the outbox columns are `text`, per §2.1). Serializing a whole jsonb array into a
`text` column is unspecified (ordering, whitespace, key order all affect the `md5`
`event_id` and the `<>` comparison). Two logically identical arrays that differ only in
jsonb key order would hash differently and emit a spurious update. Since RM/IP are not yet
written to the DB (inspection §6.1, design §3.3), this is latent, hence NIT — but it should
be pinned down before IP goes live.

**Concrete fix.** Specify the canonical text form for the array comparison and storage,
e.g. compare and store `(NEW.values->'ip_mill_rows')::text` only after normalizing via
`jsonb` (which canonicalizes key order), i.e. compare `NEW.values->'ip_mill_rows'` to
`v_prev.values->'ip_mill_rows'` as `jsonb` (not text) and store the canonical
`jsonb_stripped::text`. Add this to the §3.2.0 note.

### 6. NIT — §9 "`when others` guard lets an out-of-order apply (022 before 021) only suppress the outbox row" overstates PL/pgSQL guarantees

**Where:** §9 (apply-order belt-and-suspenders) and §10 (trigger skeleton).

**Problem.** The claim is that even if `022` (triggers) is applied before `021` (table), an
operator save still succeeds because the `begin … exception when others … end` block
catches the missing-table error. In PL/pgSQL this is *mostly* true at run time, but
`create or replace function` in `022` will itself succeed even if the referenced table does
not exist (functions are not fully parse-checked against table existence until first call
for dynamic references, but **static** `insert into sheets_sync_outbox` inside a plpgsql
function body is validated lazily, so this happens to work). The design states this as a
hard guarantee without noting it depends on plpgsql's deferred name resolution. It's a
reasonable safety net, but presenting the apply-order guard as fully bulletproof is a mild
overstatement, and the real protection is simply "apply 021 before 022" (which §9 also
states). Low impact because the correct order is documented and natural.

**Concrete fix.** Soften the wording: keep "apply 021 strictly before 022" as the real
rule, and describe the `when others` handler as a best-effort secondary guard that relies
on plpgsql deferred resolution, not a guarantee that an out-of-order apply is fully
supported.

---

## Verified Assumptions (checked against source, confirmed correct)

1. **Table/column names are real, not assumed.** `dryer_logs` (migration 003),
   `dryer_hourly_draft` (018, unique `(dryer_type, log_date, hour)`, `updated_at` +
   `last_saved_at`), `quality_control_records` (006, `tab`/`date`/`tested_by`/`values`),
   `qc_activity_draft` (020, unique `(dryer, log_date, grade)`) all match the design's
   usage. Migration numbering is 001–020 with 008/009/019 absent — confirmed by directory
   listing — so new migrations `021`/`022` continue the sequence correctly.
2. **Field remap `ifbd_dp/ifbd_mr → chamber_dp/chamber_mr`.** Confirmed in
   `DryerSection.jsx` `handleSubmit` (`chamber_dp: form.ifbd_dp`, `chamber_mr:
   form.ifbd_mr`). The design reads the DB column names (§5.3), honoring the remap.
3. **Dryer per-hour Save is an UPSERT to `dryer_hourly_draft` on
   `(dryer_type, log_date, hour)`.** Confirmed in `saveRow` (`onConflict:
   'dryer_type,log_date,hour'`). So `OLD` exists on the UPDATE path and the diff-against-OLD
   mechanism in §3.2 is feasible, and the field-entry/field-update distinction is
   genuinely derivable here.
4. **Dryer final "Save Log Sheet" is append-only INSERT to `dryer_logs`.** Confirmed in
   `handleSubmit` (`.insert([...])`, `log_rows: form.rows`). The "snapshot from `dryer_logs`,
   history from `dryer_hourly_draft`" split (§3.2) and the §3.2 "known limitation" about
   direct final saves having no field history are accurate.
5. **FG writer values shape.** Confirmed in `handlePrint`: `insert` into
   `quality_control_records` with `tab:'fg'`, `date: date || null`,
   `tested_by: testedBy || null`, and `values:{ ...captured, date, shift:null,
   batch_no:fgBatchNo||null, time, brand, product:fgSelected, grade:uplGrade,
   dryer:fgDryer }`. The design's allow-list exclusion set (`date, tested_by, shift,
   batch_no, time, brand, product, grade, dryer`) and the §3.2 NULL-safe identity
   (`coalesce`) are justified exactly by this writer. `shift` is always `null` — confirmed.
6. **RM/IP never write to Supabase.** Confirmed: `handlePrint` returns via `doPrint()`
   without any `insert` when `activeTab !== 'fg'`. The §3.3 "RM/IP gap" decision and §12.A
   flag match reality.
7. **Captured keys come from DOM via `collectReportValues()` keyed by
   `data-formula-card`/`data-test-id`/`data-param-id`/`data-upl-id`.** Confirmed; the
   allow-lists in §3.2.0 reference these ids.
8. **No pre-existing triggers / outbox / `pg_net` / `vault`.** Consistent with inspection
   §3.3; no migration defines any. The polling-outbox rationale (no new extension) is
   sound.
9. **`sms-hook` reuse claims.** Confirmed in `supabase/functions/sms-hook/index.ts`: the
   `env()` trimming helper, `Deno.serve`, service-role `createClient` reading
   `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY`, and the Auth-hook `hookError` returning HTTP
   **200** with an `{error:{http_code,…}}` body. The design's §1 statement that the new
   functions reuse the *structure* but return conventional status codes (200/401/500) is
   accurate, and the `standardwebhooks` import is indeed Auth-specific.
10. **Secrets stay out of the frontend.** The sync path adds no frontend code; the client
    keeps using the anon key. Service-role key lives only in Edge Function secrets. Design
    §7 is consistent with the codebase (client uses `VITE_SUPABASE_ANON_KEY`).
11. **Five distinct timestamps kept separate** (§3.1): `field_entry_ts`, `field_update_ts`,
    `record_ts`, `payload.final_submission_ts`, `synced_at` map to five distinct stores;
    `record_ts` and `final_submission` are not conflated. Internally consistent.
12. **No UI timestamp badge beside inputs** (§3): the design is read-only on the client and
    explicitly adds no label/badge/column/icon beside any input. Honored.
13. **SQL is non-destructive/idempotent and placed per convention** (§9): `021` uses
    `create table if not exists` (no `drop … cascade`, unlike 018/020, to avoid losing
    pending work); `022` uses `create or replace function` + `drop trigger if exists; create
    trigger`. Files live in `supabase/migrations/`, hand-run — matches the established
    convention. Google-side code under `supabase/google_sheets/`, Edge Functions under
    `supabase/functions/`. No object applied by two paths.
14. **PRESERVE-EXACTLY list** (§8): per-hour Save, Save Log Sheet, the three QC workflows,
    FG `handlePrint` guard + in-flight/double-submit guards, `qc_activity_draft` push,
    Activity live display, no recomputation of calculated results/status, roles/RLS on data
    tables. All consistent with observed source; triggers are AFTER and read-only w.r.t.
    base rows.
15. **Save never depends on Sheets reachability** (§6.1, §10): triggers do only a local
    outbox INSERT (no network, no `pg_net`), wrapped in `begin … exception when others …`
    with unconditional `return NEW`. Sheets write happens entirely out-of-band via polling.
    Architecturally sound.

## Unverified / Wrong Assumptions

1. **WRONG framing — FG all-empty business key.** The design (§5.2, §3.2) treats the
   wholly-empty business key as a live FG scenario; source shows `values.dryer` is always
   non-empty for FG (`fgDraft.dryer || 'ND1'`, stored without null-coalesce). See Finding 3.
2. **WRONG — FG Current-Records key omits `grade`.** `(date, dryer, batch_no)` does not
   uniquely identify an FG report, because the app distinguishes grades (and keys the live
   feed on `(dryer, log_date, grade)`). See Finding 2.
3. **PARTLY WRONG — snapshot `event_id` idempotency** collapses re-prints only when the
   business key is non-empty; the empty-key `source_pk` fallback breaks the "no duplicate
   current rows" claim. See Finding 1.
4. **OVERSTATED — QC `field_entry_ts` carry-forward** is presented as functional but is
   inert in the append-only model because it keys on `source_pk` (a fresh id per INSERT).
   See Finding 4.
5. **UNVERIFIED (out of this review's reach, correctly flagged by the design):** the exact
   measurement-key id strings in §3.2.0 (`fg_*`, `upl_exp_*`, `upl_omri_*`, `sulphurPowder_*`,
   `ip_*_calc`) are asserted to come from inspection §4 and the UPL/qualityUtils data files.
   I confirmed the *mechanism* (DOM scrape keyed by `data-*` ids) and the inspection field
   map lists these ids, but I did not enumerate `src/data/uplData.js` / `qualityUtils.js`
   to confirm every id string character-for-character. The implementer should diff the
   allow-list arrays in migration `022` against those files before relying on them, since a
   mistyped key would silently drop a measurement from Field Change History.
6. **UNVERIFIED — Apps Script `_SyncState` dedup set growth/compaction.** The design relies
   on a hidden `_SyncState` sheet holding processed `event_id`s indefinitely; no bound or
   compaction policy is specified. Not in scope for correctness of the gate, but worth a
   note for the implementer (an unbounded dedup sheet will eventually hit Sheets cell
   limits). Not raised as a finding because it is operational, not a design correctness
   defect for v1.
