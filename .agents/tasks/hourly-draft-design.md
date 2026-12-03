# Design — Shared 24-hour Hourly-Log Draft (Dryer Operator → Production → Activity)

## Overview

The Dryer Operator section (`DryerSection.jsx`) currently holds a full day's log sheet in `useDraft` localStorage state and only writes to Supabase on **Save Log Sheet** (`handleSubmit` → `dryer_logs`). The per-hour row **Save** button (`saveRow(i)`) is purely cosmetic: it stamps a 12-hour timestamp and flips `saved:true` in local state, persisting nothing. Because Shift 1 and Shift 2 run on **different devices**, that local draft cannot be shared, so the second operator never sees the first shift's hours.

This design adds a dedicated, temporary Supabase table (`dryer_hourly_draft`) that is the shared source of truth for in-progress hourly entries, wires the existing per-hour Save button to UPSERT one hour into it, loads non-expired draft rows back into the form on open/date/tab change (cross-device handover), and introduces a new read-only, Realtime-live **Production → Activity** view that mirrors the hourly table. The permanent **Save Log Sheet → `dryer_logs`** workflow is untouched; `useDraft` localStorage stays for single-device full-form convenience.

**Technology stack (locked):** Vite + React 18 (JSX), `@supabase/supabase-js` v2 via the existing anon-key client in `supabaseClient.js` (`supabase`, `supabaseReady`), Supabase Postgres + RLS + Realtime, plain CSS reusing `DryerSection.css` / `SubTabs.css`. No new libraries, no state manager, no test framework.

**Scope guard:** `dryer_type` here is the Dryer Operator **New/Old** distinction (`'new'|'old'`), unrelated to the QC ND1/ND2 feature. Do not touch Thermopack, Slurry, Batch, Quality Control, Store, or existing styling.

## Files to touch

| File | Change |
| --- | --- |
| `supabase/migrations/018_dryer_hourly_draft.sql` | **NEW** — table DDL, RLS (authenticated + anon), Realtime publication, active view. User runs it manually. |
| `src/components/DryerSection.jsx` | Make `saveRow(i)` async + UPSERT to `dryer_hourly_draft`; add cross-device load effect; add inline per-row error + empty-date guard. `handleSubmit` unchanged. |
| `src/components/ProductionActivity.jsx` | **NEW** — read-only live component (SubTabs host + Activity table). |
| `src/components/ProductionActivity.css` | **NEW** — thin file; mostly reuses `dr-*` / `sub-tabs` classes. |
| `src/App.jsx` | Add `ProductionActivity` lazy import; add `case 'Production'` in `renderContent()`. |

No existing migration is edited or overwritten.

---

## A. Migration `018_dryer_hourly_draft.sql`

Follow the comment style and `drop ... if exists` idempotency of `003`/`006`/`013`. The whole file must be safe to paste and re-run in the Supabase SQL editor.

### Table DDL shape

```
drop table if exists dryer_hourly_draft cascade;

create table dryer_hourly_draft (
  id            uuid default gen_random_uuid() primary key,
  dryer_type    text not null,                 -- 'new' | 'old'
  log_date      date not null,
  hour          text not null,                 -- TIME_SLOT label e.g. '08:00'
  shift         text,                          -- 'Day' | 'Night' | null
  operator      text,                          -- form operator or logged-in user name
  values        jsonb not null default '{}',   -- one hourly row's fields + client ts
  updated_at    timestamptz not null default now(),
  last_saved_at timestamptz not null default now(),  -- authoritative "latest successful hourly save" (expiry basis)
  constraint dryer_hourly_draft_uniq unique (dryer_type, log_date, hour)
);
```

**jsonb-values convention (matches `quality_control_records.values` and `dryer_logs.log_rows`):** `values` holds exactly one hour's `emptyRow()` fields — `temp_inlet, temp_outlet, temp_actual, temp_fbd1, temp_fbd2, temp_chamber, atomizer_freq, feed_fc, pressure, pt_temp, batch_no, bags_per_hr, bag_size_wt, kg_per_hr, colour, id_frequency, remarks` — plus the client `timestamp` (the existing `stamp12hr()` string) and `saved:true`. We keep `timestamp`/`saved` inside `values` so the loaded row restores the UI badge/✓ exactly as before. The DB `last_saved_at` is the authoritative expiry clock; the in-`values` `timestamp` is display only.

### Unique key semantics (documented in the migration)

`unique (dryer_type, log_date, hour)` means **one row per hour per dryer per day**. Different hours (`'08:00'` vs `'09:00'`) have different keys, so they never collide — saving one hour never touches another. The same hour saved again (same device re-save, or the other shift's device re-saving that hour) resolves to the same row: **last write wins** on that single row only. The per-hour Save path uses `upsert(..., { onConflict: 'dryer_type,log_date,hour' })`, and on every upsert sets `updated_at = now()` and `last_saved_at = now()`.

### RLS (critical)

Enable RLS and create policies for the **`authenticated`** role — this is the fix that was missing on `quality_control_records` and caused `new row violates row-level security policy`. Use the project's permissive style (`with check (true)` / `using (true)`). Add matching `anon` policies for parity with `003`/`006` (so an unauthenticated/Supabase-not-configured dev path and the read-only view both work). All policy creates are preceded by `drop policy if exists` to stay re-runnable.

```
alter table dryer_hourly_draft enable row level security;

-- authenticated (logged-in operators) — REQUIRED
drop policy if exists "authenticated_insert_dryer_draft" on dryer_hourly_draft;
create policy "authenticated_insert_dryer_draft" on dryer_hourly_draft
  for insert to authenticated with check (true);
drop policy if exists "authenticated_update_dryer_draft" on dryer_hourly_draft;
create policy "authenticated_update_dryer_draft" on dryer_hourly_draft
  for update to authenticated using (true) with check (true);
drop policy if exists "authenticated_select_dryer_draft" on dryer_hourly_draft;
create policy "authenticated_select_dryer_draft" on dryer_hourly_draft
  for select to authenticated using (true);

-- anon parity (insert/update/select) — mirror the authenticated set
drop policy if exists "anon_insert_dryer_draft" on dryer_hourly_draft;
create policy "anon_insert_dryer_draft" on dryer_hourly_draft
  for insert to anon with check (true);
drop policy if exists "anon_update_dryer_draft" on dryer_hourly_draft;
create policy "anon_update_dryer_draft" on dryer_hourly_draft
  for update to anon using (true) with check (true);
drop policy if exists "anon_select_dryer_draft" on dryer_hourly_draft;
create policy "anon_select_dryer_draft" on dryer_hourly_draft
  for select to anon using (true);
```

`upsert` needs both `insert` and `update` policies, which is why both are present for each role (unlike QC which only inserted).

### Realtime

```
alter table dryer_hourly_draft replica identity full;   -- full OLD row in update/delete payloads

do $$
begin
  alter publication supabase_realtime add table dryer_hourly_draft;
exception
  when duplicate_object then null;   -- already a member of the publication
end $$;
```

The guarded `DO` block makes the publication add idempotent on re-run. `replica identity full` ensures UPDATE payloads carry enough columns for the client filter.

### Expiry (24h, hide not delete)

Expiry is **filter-based, never a hard delete** (no `pg_cron`, no trigger delete). An entry is visible while `last_saved_at > now() - interval '24 hours'`. Provide a convenience view the Activity component and the operator-load query can both target:

```
drop view if exists dryer_hourly_draft_active;
create view dryer_hourly_draft_active as
  select * from dryer_hourly_draft
  where last_saved_at > now() - interval '24 hours';
```

A commented, optional manual cleanup statement (`delete from dryer_hourly_draft where last_saved_at < now() - interval '7 days';`) is included but left commented — permanent history lives in `dryer_logs`, so purging stale drafts is housekeeping only.

**View + RLS note:** a non-`security_invoker` view runs with the view owner's rights, so reads through `dryer_hourly_draft_active` are not blocked by RLS. To keep the client code uniform and RLS-governed, the client queries the **base table with the time filter applied in-query** (see C), and the active view is provided mainly for SQL-editor/reporting convenience. Both paths return identical rows.

---

## B. `DryerSection.jsx` — per-hour Save wiring + cross-device load

### `saveRow(i)` upsert contract

`saveRow` becomes async. The sequence:

1. **Empty-date guard.** If `!form.date`, do **not** write and do **not** mark saved. Set an inline per-row error (see UX below) with a clear message: `Set the Date before saving an hour / पहले तारीख चुनें`. Return early. (Rationale: `log_date` is part of the unique key and `not null`; without it the row is unidentifiable and cross-device load can't key it.)
2. **supabaseReady guard.** If `!supabaseReady`, keep the existing local-only behavior additively — stamp timestamp + `saved:true` in local state as today (single-device dev fallback) and skip the remote write. (The dev/unconfigured path must not break.)
3. **Build the row payload** from `form.rows[i]` (all retained fields) and compute the client timestamp with `stamp12hr()`.
4. **UPSERT** to `dryer_hourly_draft`:

```
const nowStamp = stamp12hr()
const rowValues = { ...form.rows[i], timestamp: nowStamp, saved: true }

const { error } = await supabase
  .from('dryer_hourly_draft')
  .upsert(
    {
      dryer_type: form.dryer_type,          // 'new' | 'old'
      log_date:   form.date,                // required, guarded above
      hour:       TIME_SLOTS[i],            // '08:00' etc.
      shift:      form.shift || null,
      operator:   form.operator || userName || null,
      values:     rowValues,
      updated_at:    new Date().toISOString(),
      last_saved_at: new Date().toISOString(),
    },
    { onConflict: 'dryer_type,log_date,hour' }
  )
```

5. **Failure UX.** If `error`, set an inline per-row error, and **do NOT** flip `saved:true` or set the timestamp badge — the row must not falsely show as saved. Surface `error.message` in a small, non-intrusive inline element near that row's Save cell / under the table (reuse the existing `dr-error` styling; do not add a modal or alert). The button stays enabled so the operator can retry.
6. **Success.** Only after a clean upsert, apply the existing local visual behavior additively: set `rows[i].timestamp = nowStamp` and `rows[i].saved = true` (same as today), and clear any prior per-row error. The ✓ / `dr-row-saved` styling is unchanged.

**Keying summary:** `(dryer_type = this form's dryer, log_date = form.date, hour = TIME_SLOTS[i])`; `values` = that hour's fields; `shift = form.shift`; `operator = form.operator || userName`.

**Per-row error state.** Today `saved`/`error` are form-level `useState` in `DryerForm`. Add a lightweight `rowErrors` map keyed by row index (`useState({})`), set `rowErrors[i]` on failure/guard, clear on success. Render it inline in that row's Save `<td>` (or a thin row under it) using existing `dr-error` class. This keeps it non-intrusive and per-hour, and does not disturb the form-level `error`/`saved` used by Save Log Sheet.

**`handleSubmit` is NOT changed** — Save Log Sheet still inserts the full form into `dryer_logs` as today. The two paths are independent; `dryer_hourly_draft` is a transient staging area, `dryer_logs` is the permanent record.

### Cross-device load + merge rule

Add a load effect in `DryerForm` (or lift to `DryerSection` and pass down) that fires when the form becomes relevant and whenever its key inputs change:

- **Triggers:** on mount of the form, on `activeTab` becoming this dryer (open), and on `form.date` change. Dependency array: `[supabaseReady, form.dryer_type, form.date, activeTab]`. Guard: skip if `!supabaseReady` or `!form.date`.
- **Query:** non-expired rows for this dryer+date:

```
const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
const { data } = await supabase
  .from('dryer_hourly_draft')
  .select('hour, values, shift, operator, last_saved_at')
  .eq('dryer_type', form.dryer_type)
  .eq('log_date', form.date)
  .gt('last_saved_at', cutoff)
```

- **Merge rule (documented, non-clobbering):** for each remote row, find its index via `TIME_SLOTS.indexOf(remote.hour)`. Apply the remote `values` to `form.rows[idx]` **only if the local row for that hour is empty-and-unsaved** — i.e. local `rows[idx].saved === false` AND every editable field is blank. If the local hour has either been edited (any non-empty field) or already saved locally this session, **keep the local values** (local-edit wins; never overwrite in-progress typing). This gives shift handover (second device sees Shift 1's saved hours) without clobbering the current operator's unsaved work. The merge sets `rows[idx]` from remote `values` including its `timestamp`/`saved:true`, so restored hours show the ✓ badge.
- Implemented as a single `setForm` with a functional updater that maps over `rows`.

**Edge cases:**
- Date changed to a date with no drafts → query returns `[]`, form rows stay as-is (local).
- Same hour present both locally-saved and remotely → local wins (operator's own device state is authoritative for hours they saved).
- Operator switches New↔Old tab → each form (`formNew`/`formOld`) loads its own `dryer_type`; forms stay mounted so no reload churn beyond the effect triggers.
- Realtime is **not** subscribed in DryerSection (operator view stays load-on-open to avoid overwriting active editing); live propagation is a Production → Activity concern.

### Validation of external inputs (per field)

The hourly fields are free-form text/number inputs already constrained by the existing `renderNC` (`type="number"`) / `renderTC` (`type="text"`) controls; no new validation rules are introduced for them (out of scope — "retain all existing hourly fields"). The only new required input for the shared path is **`form.date`**: required for a hour to be shared, type `date`, behavior on failure = block the save + inline message (above). `shift`/`operator` are optional and stored as `null` when blank.

---

## C. `ProductionActivity.jsx` + App wiring

### Component structure

New read-only component `ProductionActivity.jsx` (+ thin `ProductionActivity.css`). It hosts the existing `<SubTabs tabs={['Activity']} active=... onChange=... />` with a single **Activity** sub-tab (structured so more Production sub-tabs can be added later without rework). Props: `{ user }` to match the other sections (used only for display/parity; reads are RLS-governed by the session).

The Activity panel is **strictly read-only** — it renders values, never inputs or Save buttons. It shows **both dryers** (New & Old), grouped by `dryer_type` then `log_date` (most recent date first), hours in chronological `TIME_SLOTS` order within each group. It reuses the `TIME_SLOTS` ordering (import or re-declare the same constant) and renders a table mirroring the DryerSection column layout, reusing `dr-table`, `dr-td-*`, `dr-th-*` classes from `DryerSection.css` so it looks identical without restyling. Each cell reads from `row.values[field]`; the timestamp cell shows `values.timestamp`. A small header per group shows `New Dryer / नया ड्रायर — <date> — <shift>` etc. Empty state: "No active hourly entries / कोई सक्रिय प्रविष्टि नहीं".

### Data load + Realtime

- **Initial fetch** on mount: all non-expired rows, filtered client-side-and-in-query:

```
const cutoff = new Date(Date.now() - 24*60*60*1000).toISOString()
const { data } = await supabase
  .from('dryer_hourly_draft')
  .select('*')
  .gt('last_saved_at', cutoff)
  .order('log_date', { ascending: false })
  .order('hour', { ascending: true })
```

- **Realtime channel** attached after the initial fetch:

```
const channel = supabase
  .channel('dryer_hourly_draft_activity')
  .on('postgres_changes',
      { event: '*', schema: 'public', table: 'dryer_hourly_draft' },
      (payload) => applyChange(payload))
  .subscribe()
```

`applyChange` updates local component state: INSERT/UPDATE → upsert the row into the in-memory list keyed by `(dryer_type, log_date, hour)`; DELETE → remove it. After any change, **re-apply the 24h cutoff client-side as a backstop** (filter out `last_saved_at <= cutoff`) so expired rows disappear even if a stale INSERT/UPDATE arrives. Also recompute `cutoff` on a lightweight interval (e.g. every 60s) or on each render so rows age out of the view without a reload. (No timer that writes to the DB — pure client filtering.)
- **Cleanup:** `return () => supabase.removeChannel(channel)` in the `useEffect` cleanup, so the subscription is torn down on unmount. Guard the whole effect with `if (!supabaseReady) return` (and render a "Supabase not configured" notice in that case).

### App.jsx wiring

- Add to the lazy imports block:

```
const ProductionActivity = lazy(() => import('./components/ProductionActivity.jsx'))
```

- Add a `case 'Production'` to `renderContent()`'s switch, matching the exact ErrorBoundary + Suspense pattern of the other sections:

```
case 'Production':
  return (
    <ErrorBoundary label="Production">
      <Suspense fallback={<SectionLoader />}>
        <ProductionActivity user={user} />
      </Suspense>
    </ErrorBoundary>
  )
```

The `{ label: 'Production', key: 'production' }` tab already exists in `ALL_TABS`; today it falls through to `default: return null` and renders nothing. This case fixes that. `TopNav`/`SubTabs` are unchanged in behavior (SubTabs is reused as-is).

---

## Concurrency, expiry, and invariant ownership (decisions)

- **Concurrent edits across devices.** Resolved at the row grain by the unique key `(dryer_type, log_date, hour)` + upsert last-write-wins. Two devices editing *different* hours never conflict (different rows). Two devices saving the *same* hour → the later save wins that one row; this is acceptable because within a single hour+dryer+day there is one intended set of readings. No optimistic-lock/version column is added (deliberately — it would add retry UX complexity for a transient draft and is not required). The DB owns this invariant via the unique constraint.
- **"Latest successful hourly save" clock.** Owned by the DB column `last_saved_at`, set to `now()` on every upsert server-side intent (sent from client as ISO now; the DB default also backstops inserts). Expiry is computed against it everywhere (`> now() - 24h`). Centralizing on one column keeps the Activity view, the operator-load query, and the view definition consistent.
- **Expiry enforcement layer.** Enforced by **query/UI filtering**, not deletion — owned jointly by the SQL filter (`dryer_hourly_draft_active` / in-query `.gt('last_saved_at', cutoff)`) and a client-side backstop in ProductionActivity. Chosen over `pg_cron`/trigger-delete because: (1) it never destroys data that permanent `dryer_logs` doesn't also hold, (2) it needs no scheduler extension the manual-SQL workflow can't guarantee, (3) it's trivially reversible.
- **Read-only invariant for Production → Activity.** Owned by the component (renders no inputs/mutating calls). RLS still grants only select to the role for defense-in-depth, but the UI is the primary guarantee.
- **Duplicate-save protection.** The unique key makes repeated saves of the same hour idempotent (they overwrite one row), so repeated clicks cannot create duplicate rows — mirroring the "prevent duplicate records" intent.

## Testability

- **Unit-testable (logic, if a harness existed — none will be added):** the merge rule (`local-empty-and-unsaved` → take remote; else keep local) is a pure function over `(localRows, remoteRows)` and should be factored as such so it can be reasoned about and later tested; the 24h cutoff predicate; the `applyChange` upsert/delete reducer over the in-memory list.
- **Integration-testable (manual, per the task — no suite):** (1) dropdown/tab open loads prior draft on a second device; (2) saving an hour on device A appears live in Production → Activity on device B via Realtime; (3) New vs Old stay separate; (4) empty-date blocks the per-hour save with the inline message; (5) a failed upsert does not mark the row saved; (6) an entry older than 24h disappears from Activity and from operator-load without being deleted from the table; (7) Save Log Sheet still writes `dryer_logs` unchanged; (8) `npm run build` exits 0.
- **Design testability note:** keeping the merge as a pure helper and the Realtime reducer as a pure function is the main concession to testability; the DB-coupled parts (RLS, Realtime delivery) are only verifiable by integration against the live Supabase project.

## Verification plan

Run `npm run build` in `shakti-synergetics` (must exit 0). `package.json` defines only `dev`/`build`/`preview` — there is **no** `lint` script, so do not run `npm run lint`. No test suite exists and none will be added. The migration is delivered for the user to paste into the Supabase SQL editor; after running it, perform the manual integration checks above.
