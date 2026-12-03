# Design Review — Shared 24-hour Hourly-Log Draft (Dryer Operator → Production → Activity)

Reviewed document: `.agents/tasks/hourly-draft-design.md`
Reviewer: design-review subagent (fresh context, source-verified)
Scope checked against original request message index 4 ("Implement a shared 24-hour hourly-log draft for Dryer Operator and Production → Activity").

Verdict: **CHANGES_REQUESTED** (2 HIGH, 4 MEDIUM, 5 NIT)

---

## Findings

### HIGH

**1. HIGH — The per-hour Save button is permanently disabled once saved, which breaks the documented "last-write-wins re-save" and "retry after failure" semantics. (§B `saveRow`, §"Concurrency")**

Verified in `DryerSection.jsx`: the Save button is rendered as

```jsx
<button type="button" className="dr-row-save-btn"
  disabled={form.rows[i].saved}
  onClick={() => saveRow(i)}>
  {form.rows[i].saved ? '✓' : '💾'}
</button>
```

and the current `saveRow` begins with `if (p.rows[i].saved) return p`.

The design relies on re-saving the same hour in two places:
- §A "Unique key semantics": *"The same hour saved again (same device re-save ...) resolves to the same row: last write wins."*
- §"Concurrency": *"Two devices saving the same hour → the later save wins."*
- §B step 5: on failure *"The button stays enabled so the operator can retry."*

But if the first save succeeds the button is disabled forever (within the session / after a restored `saved:true` row), so a same-device correction/re-save is impossible, and a restored remote row (which carries `saved:true`) can never be edited+resaved on the loading device. The design's own merge rule brings in rows with `saved:true`, locking them.

CONCRETE FIX: Specify the button change explicitly in §B. Either (a) remove the `disabled={form.rows[i].saved}` guard and the `if (p.rows[i].saved) return p` early return so saved hours can be re-saved (recommended, matches last-write-wins), showing a distinct "re-save" affordance, or (b) keep disable only for the in-flight state and add a per-row `savingRow[i]` boolean:

```jsx
disabled={!!savingRow[i]}  // disable only while the upsert for this row is in flight
```

Also state that editing any field of a saved row must reset `rows[i].saved = false` so the ✓ reverts to 💾 and the hour can be re-saved. Pick one and write it down; today the design assumes re-save works while the code forbids it.

**2. HIGH — Cross-device load effect will fight the `useDraft` localStorage auto-save and can resurrect stale local hours, contradicting the non-clobber rule. (§B "Cross-device load + merge rule"; verified against `utils/useDraft.js`)**

`useDraft` debounces a write of the entire form state to localStorage 600 ms after every `setForm` (verified: the `useEffect([state])` writer). The forms are seeded from localStorage on mount (`readDraft`). The design adds a load effect that `setForm`s merged remote rows, but does not reconcile with the fact that:

- On mount, `formNew`/`formOld` are already populated from localStorage (possibly with hours a previous session saved locally with `saved:true`). The merge rule says remote applies "only if the local row is empty-and-unsaved", so a locally-persisted `saved:true` hour from a *different day/stale draft* will block the correct remote value, and a stale local `saved:true` row for the current date will be shown even if it was never written to the shared table — i.e. the operator sees a "saved" hour that other devices do not have.
- Every merge `setForm` re-triggers the 600 ms writer, persisting the merged (remote-sourced) rows back into localStorage. That is probably acceptable, but it is an unstated side effect and means the "transient" shared data becomes sticky in localStorage.

CONCRETE FIX: Document the interaction explicitly and add two rules:
  1. The load/merge effect must key its decision on the current `form.date`. On a `form.date` change, local rows that belong to a different date must be treated as empty for merge purposes (or the form rows reset) so stale local `saved:true` entries from another date never block/mislead. Simplest: when `form.date` changes, reset `rows` to `TIME_SLOTS.map(emptyRow())` before applying the remote merge, so the shared draft (not stale localStorage) is authoritative for a freshly chosen date.
  2. State that re-persistence to localStorage via `useDraft` after a merge is intended and harmless, OR gate the merge so it does not thrash (e.g. only run once per `(dryer_type, date)` until inputs change). Without this the "never clobber unsaved typing" guarantee is not actually met across the mount→load race.

---

### MEDIUM

**3. MEDIUM — Migration filename collision risk / wrong internal header; numbering must be 018 but the DDL header text is unspecified and 006/013 headers are mislabeled in the repo. (§"Files to touch", §A)**

Verified: latest migration on disk is `017_seed_employees.sql`, so `018_dryer_hourly_draft.sql` is the correct next number — good. However the design says "Follow the comment style ... of 003/006/013"; note that `006_quality_control_records.sql`'s own header says "MIGRATION 010" and `013`'s RLS-fix block is appended to a views file. The design does not state what the new file's header banner must say, and the task's message index 1 explicitly asked for schema changes to go into a specific migration file. 

CONCRETE FIX: Specify the exact header (`-- MIGRATION 018 — Dryer Hourly Draft (shared 24h)`), and state that `018` is a brand-new file that must NOT be merged into `013_qc_views.sql` (that file is QC-only). Add one sentence confirming the file number matches its on-disk name to avoid the 006/010 mismatch repeating.

**4. MEDIUM — `operator` fallback references `userName`, but the request wants entries identified by date/hour/dryer only; storing a potentially-empty operator is fine, yet the design never confirms `user.name` is reliably present and does not define behavior when it is blank for the Activity group header. (§B payload; §C group header; verified `DryerSection` passes `userName={user?.name ?? ''}`)**

Verified `DryerForm` receives `userName={user?.name ?? ''}` so `userName` can legitimately be `''`. The payload does `operator: form.operator || userName || null` → stores `null` when both blank (fine). But §C says the Activity group header shows `New Dryer ... — <date> — <shift>` and elsewhere implies operator display; with `operator = null` and `shift = null` the header renders dangling separators ("New Dryer — 2025-01-01 — ").

CONCRETE FIX: Define the header formatting for null `shift`/`operator` (omit the segment and its separator when the value is null/empty). Example rule: build the header from the non-empty parts joined by " — ".

**5. MEDIUM — Realtime depends on the table being in the `supabase_realtime` publication AND Realtime being enabled for the project; the `DO`-block guard only catches `duplicate_object`, not the case where the publication does not exist. (§A "Realtime")**

The guarded block:
```sql
do $$ begin
  alter publication supabase_realtime add table dryer_hourly_draft;
exception when duplicate_object then null;
end $$;
```
is re-run-safe for the "already added" case (good), but if `supabase_realtime` publication does not exist (some project states), `alter publication ... add table` raises `undefined_object`, not `duplicate_object`, and the whole migration aborts. The design claims the block "makes the publication add idempotent on re-run" — it is idempotent, but not robust to a missing publication.

CONCRETE FIX: Either broaden the handler (`when duplicate_object then null; when undefined_object then null;`) with a comment that a missing publication means Realtime is disabled and must be enabled in the dashboard, or document the precondition "Realtime must be enabled for the project (publication `supabase_realtime` exists)" as a manual step. Also note: `replica identity full` on a table with no PK-less rows is fine here (table has a PK), so leave it.

**6. MEDIUM — Unverified assumption: Activity read path relies on `authenticated`/`anon` SELECT RLS, but the design also offers a non-`security_invoker` view and then says the client uses the base table — the view's RLS-bypass is a latent data-exposure/behavior inconsistency that should be removed or made `security_invoker`. (§A "Expiry", §A "View + RLS note")**

The design correctly notes a plain view runs as owner and bypasses RLS, then says the client will query the base table instead. Shipping an RLS-bypassing view that nothing uses is dead surface area that can leak all draft rows to anyone who queries the view directly (and invites a future dev to use it). 

CONCRETE FIX: Make the convenience view explicit about security. On Postgres 15+ create it `with (security_invoker = true)` so it respects caller RLS:
```sql
create view dryer_hourly_draft_active with (security_invoker = true) as
  select * from dryer_hourly_draft
  where last_saved_at > now() - interval '24 hours';
```
If the project's Postgres is <15 (verify in Supabase — most Supabase projects are 15+), drop the view entirely and keep only the in-query `.gt('last_saved_at', cutoff)` filter. Decide one; do not ship an owner-rights view "for convenience".

---

### NIT

**7. NIT — `App.jsx` `case 'Production'` wiring is correct, but the design should note the Production tab visibility is gated by `sections.includes('production')`/admin. (§C "App.jsx wiring")**

Verified `ALL_TABS` has `{ label: 'Production', key: 'production' }` and `getAllowedTabs` filters by `user.sections`. The `case 'Production'` addition is correct and the ErrorBoundary/Suspense pattern matches siblings exactly. Just add one line: users without the `production` section (or `admin`/`all`) will not see the tab, so Activity is only visible to authorized roles — confirm that matches intent.

**8. NIT — `renderNC`/`renderTC` field validation claim is accurate but worth pinning. (§B "Validation of external inputs")**

Verified: `renderNC` renders `type="number"`, `renderTC` renders `type="text"`, with no additional constraint on the hourly cells (unlike the calibration inputs which do `/^\d*\.?\d*$/`). The design's "no new validation" stance is consistent with the code. Fine as-is; just note numeric cells store raw string values (empty string when blank), which is what `emptyRow()` produces.

**9. NIT — `shift` value domain mismatch between comment and reality. (§A DDL comment)**

The DDL comment says `shift text -- 'Day' | 'Night' | null`, and the form `<select>` uses values `'Day'`/`'Night'` (verified). But the design overview earlier wrote "'Day' | 'Night'" while the table comment at one point reads 'Day'/'Night' — consistent. Only nit: the top-of-file prose once lists shift as `'Day' | 'Night' | null` and the Activity header example uses `<shift>` directly; keep the comment as the single source. No change required beyond the header-formatting fix in finding 4.

**10. NIT — Timestamp field stored in `values` is a localized 12-hour string from `stamp12hr()`; sorting/formatting across devices with different locales may differ. (§A jsonb convention)**

Verified `stamp12hr()` uses `toLocaleTimeString('en-IN', ... hour12:true)` — locale is pinned to `en-IN`, so cross-device display is consistent. This is display-only (expiry uses `last_saved_at`), so it is fine. Nit: document that `values.timestamp` is display-only and never used for ordering/expiry (the design already implies this; make it explicit).

**11. NIT — Empty-date guard message and inline `dr-error` reuse is sound; confirm `rowErrors` does not collide with the form-level `error` state. (§B "Per-row error state")**

Verified `DryerForm` has form-level `const [error, setError] = useState('')` used by Save Log Sheet and rendered in `.dr-actions`. The design's new `rowErrors` map is a separate `useState({})`, so no collision. Good. Nit: ensure the inline per-row error element uses a unique key/placement so it does not reflow the fixed `colgroup` table layout; render it in the Save `<td>` as stated.

---

## Verified Assumptions

- **`saveRow(i)` is currently local-only / cosmetic** — CONFIRMED. It only stamps `timestamp` and sets `saved:true` in local state; it persists nothing and early-returns if already saved. (`DryerSection.jsx`)
- **`handleSubmit` writes the full form to `dryer_logs` via `.insert`** — CONFIRMED. Making `saveRow` additive and leaving `handleSubmit` untouched is feasible; they are independent. (`DryerSection.jsx`)
- **`emptyRow()` fields enumerated in the design match the code exactly** — CONFIRMED: `temp_inlet, temp_outlet, temp_actual, temp_fbd1, temp_fbd2, temp_chamber, atomizer_freq, feed_fc, pressure, pt_temp, batch_no, bags_per_hr, bag_size_wt, kg_per_hr, colour, id_frequency, remarks, timestamp, saved`. (`DryerSection.jsx`)
- **`TIME_SLOTS` is a 24-entry array starting '08:00' ending '07:00'** — CONFIRMED; `TIME_SLOTS[i]` as the `hour` key and `TIME_SLOTS.indexOf(remote.hour)` for merge are valid. (`DryerSection.jsx`)
- **`dryer_type` is `'new' | 'old'` for the Dryer Operator** — CONFIRMED via `emptyForm('new')`/`emptyForm('old')` and `003_dryer_logs.sql` comment. The scope guard separating this from QC ND1/ND2 is correct.
- **The RLS failure mode the design cites really happened to `quality_control_records`** — CONFIRMED. `006_quality_control_records.sql` created ONLY `anon` insert/select policies; `013_qc_views.sql` later ADDS `authenticated_insert_qc`/`authenticated_select_qc` to fix `new row violates row-level security policy`. The design's insistence on `authenticated` insert AND update policies is directly justified and necessary for `upsert`.
- **`003_dryer_logs.sql` style (drop-if-exists table, enable RLS, anon policies)** — CONFIRMED; the new migration mirroring this plus adding `authenticated` policies is consistent with repo conventions.
- **`013_qc_views.sql` uses `drop ... if exists` idempotency and `drop policy if exists` before create** — CONFIRMED; the design's re-runnable guard style matches.
- **Next migration number is 018** — CONFIRMED; latest on disk is `017_seed_employees.sql`.
- **`SubTabs` component API is `{ tabs, active, onChange }` and renders tab labels** — CONFIRMED; reusing it in `ProductionActivity` with `tabs={['Activity']}` is valid.
- **`App.jsx` lazy/Suspense/ErrorBoundary pattern and `ALL_TABS` Production entry** — CONFIRMED; `case 'Production'` currently falls through to `default: return null`. The proposed case matches the sibling pattern exactly.
- **`supabaseClient.js` exports `supabase` (nullable) and `supabaseReady`** — CONFIRMED; the client is anon-key only, no service-role key present. The design's "no service-role key in frontend" holds, and `supabaseReady` guards are the right dev-fallback.
- **`ProductionActivity.jsx` / `.css` do not already exist** — CONFIRMED (file search returned nothing); creating them is net-new, no overwrite.
- **`userName` is in scope inside `saveRow`** — CONFIRMED; `DryerForm` receives `userName={user?.name ?? ''}` from `DryerSection`.
- **`useDraft` auto-saves the whole state to localStorage on a 600 ms debounce and seeds from localStorage on mount** — CONFIRMED; this is the basis for finding 2.

## Unverified / Wrong Assumptions

- **"The guarded `DO` block makes the publication add idempotent on re-run."** — PARTIALLY WRONG. It handles the already-added case but NOT a missing `supabase_realtime` publication (would raise `undefined_object` and abort). See finding 5. I could not verify the live project's publication/Realtime-enabled state from the repo, so this must be checked in the Supabase dashboard.
- **"Last write wins / same-hour re-save works."** — NOT TRUE against current UI code, because the Save button disables on `saved` and `saveRow` early-returns on `saved`. The design must change the button/guard for this to hold. See finding 1.
- **"Never overwrite in-progress typing" (merge rule) holds across mount.** — UNVERIFIED/at risk due to the `useDraft` localStorage seed + debounced re-write interaction, and stale cross-date local `saved:true` rows. See finding 2.
- **Non-`security_invoker` view "both paths return identical rows."** — MISLEADING. The view bypasses RLS and the base-table query does not, so for a role lacking SELECT they would NOT return identical rows. See finding 6. (On Postgres <15 `security_invoker` is unavailable; project PG version not verified from repo.)
- **Activity group-header rendering with null `shift`/`operator`** — UNSPECIFIED; behavior with nulls not defined. See finding 4.
- **Realtime actually delivers UPDATE/DELETE with enough columns** — relies on `replica identity full`, which is set, but end-to-end delivery can only be verified by live integration (noted by the design's own testability section). Acknowledged, not a blocker beyond finding 5.
