# Design — Dryer Operator Hourly Log: Edit + Per-Field History

## Overview

This feature adds in-place EDIT of a previously saved Dryer Operator hourly row, with a durable per-field change history and a row-level timestamp trail. The history is stored as JSONB inside the **existing** `dryer_hourly_draft.values` column (decided — not a dedicated table), preserving the `(dryer_type, log_date, hour, shift)` identity, the upsert path, the single dryer-hourly trigger, the `sheets_sync_outbox` plumbing, and the Apps Script read path. **Identifier note (do not conflate):** the trigger *function* is `tg_dryer_v2_hourly()` and the *trigger* on `dryer_hourly_draft` is `trg_dryer_v2_hourly` (verified in migration 030). This design always names the function `tg_dryer_v2_hourly` and the trigger `trg_dryer_v2_hourly`. The four layers change as follows: the React `DryerSection` component gains an edit mode and writes history into `values` on Save Changes; the trigger function (migration 030 → re-created via `create or replace` in a new migration 047, with the `trg_dryer_v2_hourly` trigger dropped and re-created by its correct name) learns to fingerprint the current value **plus** its history so a genuine edit produces a new `event_id` while a no-op or replay dedups; and the Apps Script `writeDryerHourRow_` learns to render an edited cell as "current value + edit time" on top with `Previous: <v> / <ts>` lines beneath (newest-first), reusing the FG-sieve stacked-cell pattern (`'\n'` line separator). No Sheets columns or rows are added; only changed field cells are rewritten in place.

The technology stack is **locked**: Vite + React (JSX) frontend (`src/components/DryerSection.jsx`); Supabase Postgres with SQL migrations in `supabase/migrations/` (next file 047); `sheets_sync_outbox` + `sheets-sync-pull` / `sheets-sync-ack` Edge Functions + `sheets_sync_claim_batch`; one shared Google Apps Script `supabase/google_sheets/apps-script/Code.gs`. One-way Supabase → Google Sheets.

This design is for local work in the repo. Nothing is pushed or deployed; no production Supabase or Sheet is touched. DB-trigger and Apps Script behavior that the frontend build cannot verify is called out for isolated-environment testing.

---

## 1. The `values` JSONB shape

### 1.1 Current shape (unchanged, for reference)

Today `values` for a saved hour is flat:

```json
{
  "temp_inlet": "180",
  "temp_outlet": "90",
  "colour": "Normal",
  "maintenance": { "shifter_screen": "2025-02-10T08:05:10.000Z", "atomizer_water": "" },
  "operator_name": "A. Kumar",
  "timestamp": "08:05:10 AM",
  "__ts": { "temp_inlet": "2025-02-10T08:05:10.000Z", "temp_outlet": "2025-02-10T08:05:10.000Z", "colour": "2025-02-10T08:05:10.000Z" },
  "__finalized": false
}
```

Keys that already exist and are **preserved as-is**: the flat scalar field keys (current value — this is what `mergeRemoteHours` reads and what the trigger syncs today), `maintenance` (object), `operator_name`, `timestamp` (display-only en-IN string), `__ts` (per-field ISO of the *current* value — used for the Sheets per-field timestamp), and `__finalized`.

### 1.2 New keys (additive)

Two new reserved keys are added inside `values`:

- **`values.__hist`** — per-field change history. An object keyed by field key; each value is an array of `{ v, ts }` entries, **oldest-first** (index 0 = original save, last = current). Only fields that have *changed at least once* appear here; a field saved once and never edited has **no** `__hist` entry. When a field is edited, the new current `{v,ts}` is **appended**; the previous current becomes the next-to-last entry.
- **`values.__events`** — the row-level timestamp trail. An ordered array of `{ type, ts }`, oldest-first, where `type` is `'save'` for the original creation and `'edit'` for each successful edit. This drives the UI Timestamp column ("Original / Edited / Edited") and gives the trigger a cheap thing to fingerprint for the row-level event.

All `ts` values are `new Date().toISOString()` output, which always includes milliseconds and the `Z` suffix (e.g. `2025-02-10T08:05:10.000Z`). The examples below use this exact form. This matters because the trigger fingerprint folds the stored `__ts[field]` string **verbatim** into `v_fp`, so the exact ISO format is load-bearing for a deterministic `event_id` and for any exact-match test assertions.

**Oldest-first is chosen** for storage (both arrays) because it makes append-on-edit trivial and append-only (no array reversal on write, concurrency-safe merge by `ts` is simpler — see §6), the original entry is always index 0 (easy "original timestamp is permanent and never moves" guarantee), and backward-compat is natural (a pre-feature row has no arrays → treated as "original save only"). The **Sheets cell** and the **UI muted-history list** render newest-first by reversing at render time (presentation concern, not storage).

### 1.3 Deriving the pieces

- **Original per-field entry.** The oldest entry of `__hist[field]` (index 0). For a field that has never been edited, there is no `__hist[field]`; its "original" is simply the flat current value + `__ts[field]`. The first time a field is edited, the code seeds `__hist[field] = [ { v: <old current>, ts: <old __ts[field] or the row seed, see below> } ]` and then appends the new `{v, ts: commitIso}` — so the original is captured exactly once, at first edit, and never recomputed.
- **Pre-feature row seeding on first EDIT (Finding 3 — binding rule).** A row saved by today's `saveRow` has `values.timestamp` (an en-IN **localized string**, browser-local via `stamp12hr()`) and `values.__ts` (per-field ISO) but **no `values.__events`**. §9a only seeds `__events` on a *save*; it does **not** run on the Save-Changes path. So when such a legacy row is edited for the first time, the commit MUST synthesize the missing row-level and per-field originals **before** appending the edit, so the UI Timestamp column's `Original:` entry and each edited field's index-0 history are not lost. The rule:
  - **Seed `__events[0]`.** If `__events` is absent/empty, first set `__events = [ { type: 'save', ts: rowSeedIso } ]`, where `rowSeedIso` is the earliest available ISO, chosen in this order: (1) `min(Object.values(values.__ts))` if any `__ts` ISOs exist (these are real stored ISOs, the most reliable original instant); else (2) a best-effort `new Date(Date.parse(values.timestamp)).toISOString()` if `values.timestamp` parses (note: `stamp12hr()` is a *time-only* string, so this falls back to today's date — acceptable as a last-resort display seed); else (3) `commitIso` as the final fallback. Only after seeding is the `{type:'edit', ts: commitIso}` appended.
  - **Seed `__hist[field][0]`.** For each field being edited that has no `__hist[field]` yet, seed `__hist[field] = [ { v: <old current value>, ts: <values.__ts[field] if present, else rowSeedIso> } ]` before appending `{ v: <new value>, ts: commitIso }`. `values.__ts[field]` is already stored by `saveRow`, so legacy rows almost always have a real per-field original ISO; `rowSeedIso` is only a fallback for a field with no stored `__ts`.
  This guarantees an edited legacy row shows `Original: <rowSeedIso> / Edited: <commitIso>` in the Timestamp column and a correct oldest history entry per edited field, with the original timestamp preserved permanently (never recomputed on later edits). The same seeding runs on the merge path (§6) and the legacy `saveRow` path (§9a) whenever `__events` is found absent, so no code path can append an `edit` without first establishing the original `save` entry.
- **Current value.** Always the flat `values[field]` (unchanged contract). `__hist[field]` last entry mirrors it; the flat key remains the single source of truth that `mergeRemoteHours` and existing readers use. Backward compat (N2) holds because nothing requires `__hist` to exist.
- **Latest edit ts underneath a field (UI A7).** The last entry's `ts` of `__hist[field]` **when that array has length ≥ 2** (i.e. it was edited at least once). If `__hist[field]` is absent or length 1, the field was never edited → **no timestamp shown underneath** (A8).
- **Row Timestamp column (A6).** Rendered from `__events`: `Original: <fmt(ts0)> / Edited: <fmt(ts1)> / …`. Because `__events[].ts` is an ISO/UTC instant (unlike the legacy `values.timestamp`, which is an `en-IN` localized string from `stamp12hr()`), the UI MUST format each `__events` ISO with **`timeZone: 'Asia/Kolkata'`** (12-hour-with-seconds `en-IN`), matching the Apps Script `renderFieldTs_` IST rendering. This keeps the row trail, the under-field edit timestamps, and the Sheets cells showing the SAME clock value regardless of the viewer's locale/timezone. `Asia/Kolkata` is the correct **canonical** display and matches the Apps Script `renderFieldTs_` rendering exactly (Finding 7). It will also match the legacy `values.timestamp` string (produced by `stamp12hr()`, which verified uses **browser-local** time with no explicit timezone) **for IST-based operators — the expected case for this plant**; for a non-IST browser the legacy string would differ, but the canonical `Asia/Kolkata` rendering is the intended source of truth and is what the Sheets cells also show. A pre-feature row with no `__events` falls back to the single `values.timestamp` string rendered as `Original: <timestamp>`.

### 1.4 No-op detection

On Save Changes the client compares, per field, `trim(current persisted value)` vs `trim(new value)`. For `maintenance` (object) it compares the **boolean selected-state of each option** (ISO non-empty), per the precise rule in §1.5 — an off/on re-select of an already-selected option is NOT a change and its persisted ISO is kept. The no-op gate is evaluated against the **freshly-read persisted values** (see §6, read-before-write), not the stale in-memory snapshot: if, after re-basing against the fresh values, **no field differs from the fresh values**, the save is a true no-op even if it differed from the snapshot the operator opened edit mode against. On a no-op: write nothing (no `__hist` append, no `__events` append, no flat-value change, no upsert) — (A9, AT5), AND restore the row to a clean non-editing end-state identical to Cancel (`saved:true`, `rowEditing[i]=false`, values/`__ts`/`__hist`/`__events` reset to the freshly-read persisted snapshot) so the row is never left stuck in edit mode after an edit-then-revert — see §8 "No-op Save Changes end-state" (current-review Finding 2). Merely entering/leaving edit mode or pressing Cancel likewise writes nothing (A4). "Changed" includes clearing a field to empty.

### 1.5 Maintenance handling

`maintenance` is `{ shifter_screen: ISO|'', atomizer_water: ISO|'' }`. It is treated as one editable field for history purposes. Its history entry stores the whole object: `{ v: { shifter_screen, atomizer_water }, ts: <edit ISO> }`. **No-op / change rule for maintenance (precise).** `maintenance` is considered **unchanged iff, for BOTH option keys, the boolean selected-state (ISO non-empty) matches the persisted object.** The comparison is on the boolean presence, NOT on the ISO string — this matters because `toggleMaintenance` sets `m[optKey] = m[optKey] ? '' : new Date().toISOString()`, so toggling an option off-then-on within one edit session yields a *new* ISO even though the net selected-state is unchanged. Consequences, stated explicitly:
- On a **no-op** (both options' selected-state matches persisted), the **persisted maintenance object (including its original ISOs) is retained unchanged** — the transient new ISO from an off/on cycle is discarded; no `__hist`/`__events` entry is created.
- A **re-selected option that was already selected keeps its persisted ISO** (transient new ISO discarded), so an already-selected option never gets a spurious re-stamp.
- A genuine change = at least one option's selected-state flips (newly selected → stamp that option's own ISO now; newly unselected → clear it). Only then is a maintenance `__hist` entry appended.

The Apps Script renders each historical maintenance object with the dedicated `dryerMaintCellWithHistory_` helper (§3.2), which calls `renderDryerMaintenance_` per object; the entry-level `ts` is informational and the displayed time comes from each option's own ISO (C6).

### 1.5a Editable / history-tracked field set (explicit)

The trigger allow-list / `DRYER_V2_HOURLY_COLS` include `operator_name` and `remarks` alongside the operator-entered scalars. These are NOT all treated the same for edit/history:

- **History-tracked (get `__hist` entries, drive the per-field fingerprint term, show an under-field edit timestamp):** the operator-entered scalar fields enumerated in `emptyRow()` that are synced — `temp_inlet`, `temp_outlet`, `temp_actual`, `temp_fbd1`, `temp_fbd2`, `temp_chamber`, `atomizer_freq`, `feed_fc`, `c_pressure`, `pressure`, `pt_temp`, `batch_no`, `bags_per_hr`, `bag_size_wt`, `kg_per_hr`, `colour`, `id_frequency`, `remarks` — **plus `maintenance`**. `remarks` IS an operator-typed field, so it IS history-tracked like the other scalars.
- **Bookkeeping (NOT history-tracked, no `__hist`, no under-field timestamp):** `operator_name` and `timestamp`. `operator_name` is set from the logged-in user (`savedBy`), not typed in the hourly inputs, so it must never generate a surprise history entry when a *different* operator edits the hour.
  - **`operator_name` on edit — decision:** it is **preserved** (the edit does NOT overwrite it to the current editor). Rationale: `operator_name` records who originally saved/entered the hour; an editor correcting a value should not silently reassign authorship, and the row-level `__events` edit trail already records that an edit happened. (If the business later wants "last editor," that is a separate field, out of scope here.)
  - **Fingerprint reconciliation:** because `operator_name` is preserved unchanged on edit, its fingerprint term is unchanged by an edit, so an edit by a different operator does NOT by itself mint a new `event_id` — only a genuine change to a history-tracked field does. This keeps AT3 (untouched fields gain no history) and B7 consistent. `operator_name` remains in the payload `values` (so the Sheets "Operator Name" cell keeps rendering) but is excluded from `__hist`.

### 1.6 Concrete JSON examples

**(a) Original save** — hour saved once, two fields entered:

```json
{
  "temp_inlet": "180",
  "colour": "Normal",
  "operator_name": "A. Kumar",
  "timestamp": "08:05:10 AM",
  "__ts": { "temp_inlet": "2025-02-10T08:05:10.000Z", "colour": "2025-02-10T08:05:10.000Z" },
  "__events": [ { "type": "save", "ts": "2025-02-10T08:05:10.000Z" } ]
}
```

No `__hist` yet (nothing edited). Timestamp column: `Original: 08:05:10 AM`. Neither field shows an underneath timestamp.

**(b) One edit** — `temp_inlet` 180 → 185 at 09:20:15:

```json
{
  "temp_inlet": "185",
  "colour": "Normal",
  "timestamp": "08:05:10 AM",
  "__ts": { "temp_inlet": "2025-02-10T09:20:15.000Z", "colour": "2025-02-10T08:05:10.000Z" },
  "__hist": {
    "temp_inlet": [
      { "v": "180", "ts": "2025-02-10T08:05:10.000Z" },
      { "v": "185", "ts": "2025-02-10T09:20:15.000Z" }
    ]
  },
  "__events": [
    { "type": "save", "ts": "2025-02-10T08:05:10.000Z" },
    { "type": "edit", "ts": "2025-02-10T09:20:15.000Z" }
  ]
}
```

`temp_inlet` shows latest-edit `09:20:15` underneath + muted previous `180 (08:05:10)`. `colour` shows nothing underneath. Timestamp column: `Original: 08:05:10 AM / Edited: 09:20:15 AM`.

**(c) Multiple edits on one field** — `temp_inlet` 185 → 190 at 10:15:30:

```json
{
  "temp_inlet": "190",
  "__ts": { "temp_inlet": "2025-02-10T10:15:30.000Z", "colour": "2025-02-10T08:05:10.000Z" },
  "__hist": {
    "temp_inlet": [
      { "v": "180", "ts": "2025-02-10T08:05:10.000Z" },
      { "v": "185", "ts": "2025-02-10T09:20:15.000Z" },
      { "v": "190", "ts": "2025-02-10T10:15:30.000Z" }
    ]
  },
  "__events": [
    { "type": "save", "ts": "2025-02-10T08:05:10.000Z" },
    { "type": "edit", "ts": "2025-02-10T09:20:15.000Z" },
    { "type": "edit", "ts": "2025-02-10T10:15:30.000Z" }
  ]
}
```

**(d) Multi-field edit in one Save Changes** — `temp_inlet` 190 → 192 and `colour` Normal → OMRI, saved together. Both changed fields share the **single** `commitIso` (`2025-02-10T11:00:00.000Z`) in `__ts`, in each field's appended `__hist` entry, and in the one `__events` edit entry (the shared-commit rule, §2.4 / Finding 2), producing exactly **one** `__events` edit entry:

```json
{
  "temp_inlet": "192",
  "colour": "OMRI",
  "__ts": { "temp_inlet": "2025-02-10T11:00:00.000Z", "colour": "2025-02-10T11:00:00.000Z" },
  "__hist": {
    "temp_inlet": [
      { "v": "180", "ts": "2025-02-10T08:05:10.000Z" },
      { "v": "185", "ts": "2025-02-10T09:20:15.000Z" },
      { "v": "190", "ts": "2025-02-10T10:15:30.000Z" },
      { "v": "192", "ts": "2025-02-10T11:00:00.000Z" }
    ],
    "colour": [
      { "v": "Normal", "ts": "2025-02-10T08:05:10.000Z" },
      { "v": "OMRI",   "ts": "2025-02-10T11:00:00.000Z" }
    ]
  },
  "__events": [
    { "type": "save", "ts": "2025-02-10T08:05:10.000Z" },
    { "type": "edit", "ts": "2025-02-10T09:20:15.000Z" },
    { "type": "edit", "ts": "2025-02-10T10:15:30.000Z" },
    { "type": "edit", "ts": "2025-02-10T11:00:00.000Z" }
  ]
}
```

Both edited fields' histories grow independently; one shared `edit` event. Untouched fields gain nothing (AT3).

**(e) No-op edit** — operator opens edit mode, changes nothing, presses Save Changes. The persisted `values` is **byte-identical** to example (d). No new `__hist` entry, no new `__events` entry, no changed flat value. The client detects zero diffs and **does not call upsert at all** (so no DB write, no trigger fire, no new `event_id`).

---

## 2. Trigger fingerprint (`v_fp`), `event_id`, and payload

### 2.1 Goal

A genuine edit must yield a **new** `event_id` (so a fresh `dryer_hour` outbox event syncs to Sheets); a no-op re-save and an identical replay must yield the **same** `event_id` so `on conflict (event_id) do nothing` dedups (no duplicate row, no duplicate history). `source_pk` must stay `dryer_type|log_date|shift|hour` — assembled from the **column** `NEW.log_date::text` (verified in 030) — so the same sheet row is updated in place. (Terminology note, current-review Finding 3: the source_pk segment is the column `log_date`; the separate *payload* key for the same value is `date`. Both are copied verbatim from 030 in migration 047 — see §4 — and must not be transposed.) `__finalized` stays excluded from the fingerprint.

### 2.2 Current fingerprint

Migration 030's `tg_dryer_v2_hourly` builds `v_fp` per field as `key=value@<__ts[key]>;` (maintenance as `maintenance=<object json>;`) and sets `event_id = md5('dryer_hour|' || v_src_pk || '|' || md5(v_fp))`. Because `__ts[field]` is bumped on every genuine field change by the client, an edit that changes a value already changes `v_fp` today — **but** the payload carries only the current value + current ts, which is not enough for the Apps Script to rebuild the `Previous:` lines.

### 2.3 Change

Re-create the trigger function `tg_dryer_v2_hourly()` (in migration 047) — leaving the trigger name `trg_dryer_v2_hourly` intact — so that, for each synced field, the fingerprint folds in the field's **history length and latest ts** in addition to the current value+ts, and the payload carries the full per-field history array.

**The emit condition changes from "non-empty current value" to "non-empty current value OR has a `__hist[fk]` array" (Finding 1).** The existing trigger (030) folds a scalar into `v_vals`/`v_fp` only when `nullif(trim(coalesce(NEW.values->>v_k,'')),'')` is non-null, and the maintenance branch only when at least one option is non-empty. That is correct for the create-only world, but it means a field **cleared to empty on an edit never reaches the payload**, so the Sheets cell would keep showing the stale old value and no `Previous:` line would ever be written — violating C2 and the edit-propagation intent (§1.4 counts clearing as a real change). The fix is: a history-tracked field emits whenever it has a `__hist[fk]` array, **independent of the current value being empty**.

Concretely, for each allow-listed scalar field `v_k`, compute `v_hist := NEW.values->'__hist'->v_k` and `v_has_hist := (jsonb_typeof(v_hist) = 'array' and jsonb_array_length(v_hist) > 0)`, then:

- Emit the field when `nullif(trim(coalesce(NEW.values->>v_k,'')),'') is not null OR v_has_hist`.
- Build the term as 030 does, and append the `#<hist_len>` suffix **only when `v_has_hist`** (so a never-edited field reproduces its exact 030 term for backward compat — N2, §4):
  ```sql
  v_fp := v_fp || v_k || '=' || coalesce(NEW.values->>v_k,'')
               || '@' || coalesce(v_tsobj->>v_k,'');
  if v_has_hist then
    v_fp := v_fp || '#' || jsonb_array_length(v_hist)::text;
  end if;
  v_fp := v_fp || ';';
  ```
  A never-edited field (no `__hist[fk]`) therefore folds exactly `v_k=value@<ts>;` — byte-identical to 030. An edited field folds `v_k=value@<ts>#<len>;`, where the current value is `coalesce(…,'')` so a cleared field contributes `v_k=@<new ts>#<len>;` — its term does not disappear; see §2.4a.
- Payload `values[v_k]` stays the current value (may be `''` for a cleared field — the reader contract still holds, an older Apps Script simply renders an empty current cell); payload gains `hist[v_k]` = the `__hist[v_k]` array **whenever `v_has_hist`, even if the current value is empty** (Finding 1). Fields that have never been edited (no `__hist[fk]`) and have a non-empty value emit `values[v_k]` with no `hist[v_k]` exactly as today.
- **Payload `ts[v_k]` is grown UNCONDITIONALLY for every emitted field (current-review Finding 1).** In migration 030 the `v_ts` object is built only *inside* the `if nullif(trim(coalesce(NEW.values->>v_k,'')),'') is not null` branch (verified: line 88 of 030 sits inside that `if`), so a field that emits **only** because `v_has_hist` (the cleared-but-edited case) would, under a literal copy of 030, get **no** `ts[v_k]` entry. That is a silent divergence from the 030 payload contract (`ts` is supposed to carry a timestamp for every field in `values`). The trigger therefore MUST, for every field it emits — whether because the current value is non-empty **or** because `v_has_hist` — also set:
  ```sql
  v_ts := v_ts || jsonb_build_object(v_k, coalesce(v_tsobj->>v_k, ''));
  ```
  i.e. the *same* `v_ts` growth 030 performs, but moved so it runs for **any** emitted field (unconditional on the value being non-empty). This keeps `p.ts[v_k]` present for every key in `p.values`/`p.hist`, so the payload's `ts` object never diverges from its 030 contract. The identical rule applies to `maintenance` (grow `v_ts.maintenance`-equivalent handling is N/A — maintenance has no `__ts` scalar — but the principle of "emit the ts whenever the field emits" governs the scalars). **Reader note:** the Apps Script history renderer `dryerCellWithHistory_` reads each entry's timestamp from the **`hist[].ts` array entries** (`cur.ts`), *not* from `p.ts[v_k]`; `p.ts[v_k]` is only the **backward-compat fallback** that `dryerCellWithTs_(vals[fk], ts[fk])` uses for a never-edited field (no `hist[fk]`). So growing `v_ts` unconditionally has no effect on the edited-field rendering path; it exists purely to honor the 030 payload contract and to keep the never-edited fallback correct. This is harmless either way for the renderer, but the design fixes the construction so the implementer does not have to resolve the 030-copy ambiguity.
- **Maintenance (Finding 4):** compute `v_mhist := NEW.values->'__hist'->'maintenance'` and `v_mhas := (jsonb_typeof(v_mhist) = 'array' and jsonb_array_length(v_mhist) > 0)`. Emit `maintenance` into the payload when **either** at least one option is non-empty **OR** `v_mhas` — so a fully-deselected (deselect-all) maintenance edit still reaches Apps Script and clears the stale cell. Fold the term exactly as 030 does (`maintenance=<object json>;`) and append the `#<hist_len>` suffix **only when `v_mhas`** — so a never-edited maintenance object reproduces its exact 030 term for backward compat (same rule as the scalars above). Attach `hist.maintenance = v_mhist` whenever `v_mhas`.

The row-level trail is **also** folded in, but the term MUST be null-safe and MUST preserve the exact 030 fingerprint for any row that has no `__events` array (pre-feature rows — N2). The naive form `v_fp := v_fp || '__events=' || jsonb_array_length(NEW.values->'__events') || …` is **wrong**: for a row without `__events`, `NEW.values->'__events'` is SQL NULL, `jsonb_array_length(NULL)` is NULL, and `'__events=' || NULL` makes the **entire** `v_fp` NULL → `md5(v_fp)` NULL → `event_id` NULL. Since `event_id` is the outbox conflict key (`on conflict (event_id) do nothing`) and the row's PK input, a NULL `event_id` either hard-fails the insert inside the exception wrapper (sync silently dropped) or corrupts dedup. This would also break the N2 claim that pre-feature rows keep an unchanged `event_id`.

**Backward-compat intent (stated explicitly, per Finding 1): the `__events` term is OMITTED ENTIRELY when the array is absent, so an un-migrated / pre-feature row reproduces the EXACT 030 fingerprint and its `event_id` is byte-identical to before this feature — zero spurious re-sync.** Concretely, declare near the other locals:

```sql
v_events  jsonb := case when jsonb_typeof(NEW.values->'__events') = 'array'
                        then NEW.values->'__events' else null end;
```

and append the term only when the array is actually present:

```sql
if v_events is not null then
  v_fp := v_fp || '__events=' || jsonb_array_length(v_events)::text
               || '@' || coalesce(v_events->-1->>'ts', '') || ';';
end if;
```

A pre-feature row (`v_events is null`) contributes **nothing** to `v_fp` for this term — identical to 030 — so its `event_id` is unchanged. A feature row (array present) folds in `__events=<len>@<last ts>;`, which changes whenever a new edit event is appended. This guarantees the fingerprint changes on a genuine edit even in the (impossible-by-design but defensive) case where a value reverts to a prior string: the appended `edit` event still makes `event_id` new. (The per-field `#<hist_len>` term below is likewise null-safe — `jsonb_array_length` of an absent `__hist[fk]` is never evaluated because `hist_len` is computed as `jsonb_array_length(v_hist)` only when `v_has_hist`, else the literal `0`.)

`operator_name` stays in the fingerprint and payload exactly as in migration 030 (it is a synced field), but it carries **no `__hist` term** and the client preserves it unchanged across an edit (§1.5a), so an edit by a different operator does not change its fingerprint term and does not by itself mint a new `event_id`. `remarks` is a history-tracked scalar and folds its `#<hist_len>` term like any other scalar. `timestamp` and `__finalized` are never read into `v_fp` or the payload (preserved exclusion). `source_pk` and `event_id` formula shape (`md5('dryer_hour|' || v_src_pk || '|' || md5(v_fp))`) are unchanged — only the *contents* of `v_fp` and the payload grow.

### 2.4 Per-field `__ts` bump invariant (fingerprint guarantee)

**Invariant:** on every genuine per-field change — including reverting a field to a value it held earlier — Save Changes sets `__ts[field] = <edit ISO>` **computed at commit time, from the freshly-read base (§6), not from the stale in-memory snapshot**. Because the per-field fingerprint term is `key=value@<__ts[field]>#<hist_len>`, this guarantees the term always changes on a real edit: even if a revert makes `value` equal a prior string, the fresh `__ts[field]` (and the incremented `hist_len`) differ, so `event_id` is new. The `__events` term (§2.3) is a redundant belt-and-suspenders guard, not the load-bearing mechanism.

Implementation note: the live-typing `setRow`/`toggleMaintenance` paths already stamp `__ts` via `stampTs` (verified: `stampTs` returns a **fresh ISO on every keystroke** when `was !== now`). The **Save-Changes commit** must additionally (re)derive `__ts[field]` for every field it decides is changed *relative to the freshly-read base*, so a stale snapshot can never leave `__ts` unchanged. This `__ts` write is part of the Save-Changes commit, not only the live-typing path.

**Single shared commit timestamp per Save Changes (Finding 2 — binding rule).** Because `stampTs` stamps each field at keystroke time, two fields typed seconds apart would otherwise carry *different* `__ts` ISOs, and a multi-field edit's per-field `__hist` entries would diverge from the single `__events` edit entry — making AT3 ("exactly one `Edited:`") and §1.6(d) ("both fields = `11:00:00.000Z`, one edit event") unreproducible and leaving it ambiguous which field's ISO the one edit event uses. The commit therefore **discards the per-keystroke `__ts` values and uses one canonical commit instant**:

> Compute `const commitIso = new Date().toISOString()` **exactly once** at the top of the Save-Changes commit (after the §6 re-read). Then, for **every** field determined changed-vs-the-freshly-read-base:
> - set `__ts[field] = commitIso` (overwriting whatever keystroke ISO `stampTs` left),
> - append `{ v: <new value>, ts: commitIso }` to `__hist[field]` (seeding `__hist[field][0]` first if absent — §1.3 / Finding 3),
> - and append **exactly one** `{ type: 'edit', ts: commitIso }` to `__events` for the whole Save Changes (not one per field).
>
> For `maintenance`, the per-option ISO rule in §1.5 still governs each option's **own** ISO inside the object `v` (a newly-selected option is stamped with its own `new Date().toISOString()` from `toggleMaintenance`, which is what the Sheets per-option time renders — C6); but the maintenance `__hist` **entry-level** `ts` is `commitIso`, matching every other changed field and the single edit event.

This guarantees: one `commitIso` shared by all changed fields' `__ts`, all their `__hist` entry `ts`, and the one `__events` edit `ts` — so §1.6(d) and AT3 hold exactly, and the per-field fingerprint invariant (the `__ts[field]` term always changes on a real edit) is satisfied because `commitIso` is strictly newer than any prior `__ts[field]`.

**`__events` canonical-order invariant (Finding 6).** The `__events` fingerprint term (§2.3) is `__events=<length>@<last ts>`, so its determinism depends on every converged device producing the same array. The client therefore MUST maintain `__events` (and every `__hist[field]`) as a canonical sequence **before persisting**: always **sorted oldest-first by `ts`** and **deduped by the composite key** `(ts, value)` for `__hist` entries and `(ts, type)` for `__events` entries (an entry whose composite key already exists is not appended again; see §6 Finding 5 for why the tie-break is the pair, not `ts` alone). The merge-by-ts in §6 produces exactly this canonical form. Because the trigger reads the *post-merge persisted* array (not an in-flight client view), two devices that have both converged on the same union compute the identical `length` + `last ts`, hence the identical `event_id` — they cannot mint two different events for the same logical post-merge state. A transient pre-convergence divergence (two devices briefly holding different `__events` lengths) is harmless even if it produced two outbox rows: both carry the same `source_pk`, so Apps Script updates the **same** sheet row in place and the second write is a deterministic rebuild from the (by-then converged) `hist` payload — no duplicate row, no duplicated `Previous:` lines. This invariant is stated here rather than left implicit so the implementer sorts+dedups by `ts` at the exact point history is written.

### 2.4a Resulting behavior (idempotency argument)

- **First save:** `__hist` empty, one `save` event → some `event_id = E0`. New row in Sheets.
- **Edit (value changed):** a field's `__hist` grows (len +1, new latest ts) and `__events` gains an `edit` entry → `v_fp` differs → **new** `event_id = E1 ≠ E0`. New outbox event → Sheets row updated in place.
- **Edit (field cleared to empty) (Finding 3):** when a field is edited `180` → `''`, its per-field `v_fp` term does **not** disappear — under §2.3 the term is `v_k=@<new __ts>#<hist_len+1>` (the current value folds as `coalesce(…,'')`, and the field still emits because `v_has_hist` is true). The new `__ts[v_k]`, the incremented `hist_len`, and the appended `__events` edit term all change `v_fp`, so `event_id` is new and the cleared value propagates. (The design's "term always changes" mechanism from §2.4 therefore holds for the clear case too — the term changes rather than the earlier wording's "term disappears".) **`v_any` / wholly-empty guard:** `operator_name` is always non-empty on a saved hour (it is `savedBy`) and is in the allow-list, so `v_any` stays true and the `if not v_any then return NEW` early-out is never hit for a real saved hour even when every history-tracked scalar is cleared; a wholly-empty payload is never emitted. (`remarks`, when present, reinforces this but is not required — `operator_name` alone keeps `v_any` true.)
- **No-op re-save:** the client writes nothing, so the trigger does not even fire. Even if some unrelated path re-upserted identical `values`, `v_fp` would be identical → same `event_id` → `on conflict do nothing` dedups.
- **Replay** (same outbox row re-served to Apps Script after a lost ack): identical `event_id`, identical payload. The Apps Script rebuild is deterministic from `hist` (full array), so re-writing the cell produces the **same** content — no duplicated `Previous:` lines (§3).
- **Older event cannot clobber newer** (D6): see §6; the payload always carries the full history up to that event, and the Apps Script rebuilds the cell from the payload's history (not by appending to whatever is already in the cell), so a late-arriving older event would at worst rewrite the cell to an older-but-consistent state — and the concurrency guard in §6 prevents the older state from ever being persisted/emitted after a newer one.

### 2.5 Payload example (edit from §1.6(d))

```json
{
  "dryer_type": "new",
  "date": "2025-02-10",
  "shift": "Day",
  "hour": "08:00",
  "values": { "temp_inlet": "192", "colour": "OMRI", "operator_name": "A. Kumar" },
  "ts":     { "temp_inlet": "2025-02-10T11:00:00.000Z", "colour": "2025-02-10T11:00:00.000Z" },
  "hist": {
    "temp_inlet": [
      { "v": "180", "ts": "2025-02-10T08:05:10.000Z" },
      { "v": "185", "ts": "2025-02-10T09:20:15.000Z" },
      { "v": "190", "ts": "2025-02-10T10:15:30.000Z" },
      { "v": "192", "ts": "2025-02-10T11:00:00.000Z" }
    ],
    "colour": [
      { "v": "Normal", "ts": "2025-02-10T08:05:10.000Z" },
      { "v": "OMRI",   "ts": "2025-02-10T11:00:00.000Z" }
    ]
  }
}
```

`values`/`ts` keep their existing shape so an older Apps Script still renders the current value correctly; `hist` is additive.

---

## 3. Apps Script cell rebuild

### 3.1 Current write

`writeDryerHourRow_` reads the existing row by hidden key `H|date|shift|hour` (`dryerFindRow_`), builds the full row from current cell values (preserving cells not in this event), overwrites only cells present in `p.values` via `dryerCellWithTs_(value, iso)` (which renders `value + '\n' + IST-time`), and writes back with `setValues`. Unchanged cells are left intact because the row is read first and only present keys are overwritten.

### 3.2 Change

Add a history-aware cell renderer and use it when `p.hist[fk]` is present; otherwise keep the existing `dryerCellWithTs_` path (backward compatible with pre-feature / never-edited fields). Because `maintenance` carries an **object** `v` (not a scalar) and must be rendered by the existing `renderDryerMaintenance_` (which uses each option's OWN per-option ISO, ignoring any passed-in `ts`), there are **two concrete renderers**, selected by field kind. Both mirror the FG-sieve stacked-cell pattern (`FG_SIEVE_LINE_SEP = '\n'`) and both render NEWEST-FIRST.

**Scalar fields** — `dryerCellWithHistory_(hist)`:

```
function dryerCellWithHistory_(hist) {
  // hist = [ {v, ts}, ... ] oldest-first. Render NEWEST-FIRST:
  //   line 1:            <current v>  '\n'  <current ts IST>
  //   then per previous: 'Previous: ' <v> ' / ' <ts IST>
  var n = hist.length;
  var cur = hist[n - 1];
  var lines = [ coalesce_(cur.v), renderFieldTs_('qc_fg', cur.ts) ];   // value + its edit time
  for (var i = n - 2; i >= 0; i--) {                                   // newest-first previous
    lines.push('Previous: ' + coalesce_(hist[i].v) + ' / ' + renderFieldTs_('qc_fg', hist[i].ts));
  }
  return lines.join(FG_SIEVE_LINE_SEP);
}
```

**Maintenance field** — `dryerMaintCellWithHistory_(hist)` (dedicated branch):

```
function dryerMaintCellWithHistory_(hist) {
  // hist = [ {v:{shifter_screen,atomizer_water}, ts}, ... ] oldest-first.
  // The entry-level `ts` is INFORMATIONAL only; the displayed time for each
  // selected option comes from that option's own ISO inside `v`, via
  // renderDryerMaintenance_ (C6). Render NEWEST-FIRST:
  //   current (newest) entry: renderDryerMaintenance_(cur.v) verbatim (may be
  //     multi-line — one line per selected option, each with its own time).
  //   each previous entry:    a SINGLE 'Previous: ' line, with the object's own
  //     internal newlines collapsed to ' ; ' so newest-first ordering across
  //     entries stays unambiguous (one Previous line == one prior maintenance state).
  var n = hist.length;
  var cur = renderDryerMaintenance_(hist[n - 1].v);           // '' if nothing selected
  var lines = (cur === '') ? [] : [cur];
  for (var i = n - 2; i >= 0; i--) {
    var prev = renderDryerMaintenance_(hist[i].v).replace(/\n/g, ' ; ');
    lines.push('Previous: ' + (prev === '' ? '(none)' : prev));
  }
  return lines.join(FG_SIEVE_LINE_SEP);
}
```

In `writeDryerHourRow_`, for each `DRYER_V2_HOURLY_COLS` field `fk`, **the `p.hist[fk]` presence test comes FIRST, before the `vals[fk]` non-empty test** (Findings 1 & 4). This is the load-bearing ordering: it guarantees a cleared field (empty `vals[fk]` but present `hist[fk]`) is rewritten with its history — including the blank current line + `Previous:` lines — rather than falling through to "leave the cell as read" and keeping the stale value.

- If `fk === 'maintenance'`:
  - If `p.hist && Array.isArray(p.hist.maintenance) && p.hist.maintenance.length` → `out[3+c] = dryerMaintCellWithHistory_(p.hist.maintenance)`. **This branch is selected on `p.hist.maintenance` presence first**, so a deselect-all edit (current object both-empty, history present) still rewrites the cell to show only the `Previous:` lines — the stale selected state is cleared (Finding 4).
  - Else → the existing single-object branch: `var mCell = renderDryerMaintenance_(vals[fk]); if (mCell !== '') out[3+c] = mCell;` (unchanged, backward compatible).
- Else (scalar field):
  - If `p.hist && Array.isArray(p.hist[fk]) && p.hist[fk].length` → `out[3+c] = dryerCellWithHistory_(p.hist[fk])`. **Checked before the `vals[fk]` non-empty test**, so a cleared-to-empty field is rewritten via its history (Finding 1); `dryerCellWithHistory_` renders the empty current value correctly through `coalesce_(cur.v)` (blank top line + edit time, then `Previous:` lines).
  - Else if `vals[fk]` present and non-empty → existing `dryerCellWithTs_(vals[fk], ts[fk])` (unchanged, never-edited field).
  - Else → leave the cell as read (unchanged cell untouched — C3).

All timestamps come from the payload's ISO moments via `renderFieldTs_` (IST), never Apps Script execution time (C6). Row matched in place by `H|date|shift|hour`; never appends/duplicates/clear-rebuilds for an edit (C4, D3). Determinism: the full `hist` array is the sole input, so a replay rewrites the identical cell content — no duplicated `Previous:` lines (D4).

### 3.3 Before/after cell example

`temp_inlet` after the §1.6(c) three-edit history, cell content (one cell, `\n`-separated, wrapping on):

```
190
10:15:30 AM
Previous: 185 / 09:20:15 AM
Previous: 180 / 08:05:10 AM
```

Before the first edit the same cell was:

```
180
08:05:10 AM
```

A never-edited field (e.g. `colour` in §1.6(b)) stays `Normal\n08:05:10 AM` — untouched.

**Cleared-field before/after example (Finding 1).** `temp_inlet` `180` cleared to `''` at 09:20:15. `__hist.temp_inlet = [ {v:"180", ts:"…08:05:10Z"}, {v:"", ts:"…09:20:15Z"} ]`; the payload carries `values.temp_inlet = ""` and `hist.temp_inlet` (emitted despite the empty current value). The cell is rewritten to:

```
<blank>
09:20:15 AM
Previous: 180 / 08:05:10 AM
```

i.e. a blank current line + its edit time (so the reader sees the value was cleared at 09:20:15), then the prior `180` beneath. Without the Finding-1 fix the cell would have kept `180\n08:05:10 AM` and diverged from the DB.

**Cell wrapping is guaranteed.** The Dryer V2 "New Dryer"/"Old Dryer" hourly tabs are formatted through `formatQcTab_` (verified: `initDryerTabs`/`resetDryerTabsClean` call it at tab creation, and the sync tick re-applies it to every touched Dryer tab), and `formatQcTab_` calls `fullRange.setWrap(true)` on the visible range. So the `\n`-stacked history renders as separate lines in the one cell, exactly like the FG-sieve pattern; no extra wrap call is needed in `writeDryerHourRow_`.

**Maintenance before/after example.** Suppose `maintenance` was originally `{ shifter_screen: '2025-02-10T08:05:10.000Z', atomizer_water: '' }` (only Shifter-Screen selected), then edited at 11:00:00 to also select Atomizer-Water (`{ shifter_screen: '2025-02-10T08:05:10.000Z', atomizer_water: '2025-02-10T11:00:00.000Z' }`). `__hist.maintenance` is:

```json
[
  { "v": { "shifter_screen": "2025-02-10T08:05:10.000Z", "atomizer_water": "" }, "ts": "2025-02-10T08:05:10.000Z" },
  { "v": { "shifter_screen": "2025-02-10T08:05:10.000Z", "atomizer_water": "2025-02-10T11:00:00.000Z" }, "ts": "2025-02-10T11:00:00.000Z" }
]
```

`dryerMaintCellWithHistory_` renders the cell (one cell, `\n`-separated) as:

```
Shifter-Screen Cleaning  —  08:05:10 AM
Atomizer-Water Cleaning  —  11:00:00 AM
Previous: Shifter-Screen Cleaning  —  08:05:10 AM
```

The current (newest) entry uses `renderDryerMaintenance_` verbatim (its two selected options, each with its own IST time from the object's ISO — C6). The single prior state is one collapsed `Previous:` line. Before the edit the same cell was just `Shifter-Screen Cleaning  —  08:05:10 AM`.

**`(none)` sentinel — confirmed intended rendering (current-review Finding 4).** A prior maintenance state in which **nothing was selected** renders, via `renderDryerMaintenance_`, as the empty string `''`. `dryerMaintCellWithHistory_` deliberately renders such a prior entry as the literal `Previous: (none)` rather than omitting it. This is the intended behavior and is retained on purpose: dropping the entry would hide a real historical transition (e.g. an option was selected, then deselected-all, then reselected — the middle "nothing selected" state is a genuine edit the operator made and must remain visible in the stacked history). Concrete example — maintenance edited `Shifter-Screen selected` → `all deselected` (11:00:00) → `Atomizer-Water selected` (12:30:00), `__hist.maintenance` has three entries; the cell renders newest-first as:

```
Atomizer-Water Cleaning  —  12:30:00 PM
Previous: (none)
Previous: Shifter-Screen Cleaning  —  08:05:10 AM
```

The middle `Previous: (none)` line is the all-deselected state at 11:00:00. `(none)` is the one new user-facing string this feature introduces; it appears only for a prior nothing-selected maintenance state (the current/newest line, when nothing is selected, renders as an empty current line exactly like a cleared scalar — see the deselect-all handling in §3.2, where `cur === ''` yields no current line and only the `Previous:` lines show).

---

## 4. Migration

**No schema change is required.** History lives entirely in the existing `values` JSONB; the existing authenticated UPDATE RLS policy (migration 018) already permits writing `values`; the unique constraint, realtime publication, and `dryer_hourly_draft_active` view are unaffected. The flat-value contract that `mergeRemoteHours` and Production → Activity rely on is unchanged.

The **trigger function** `tg_dryer_v2_hourly()` must change (§2). Because the trigger body is SQL, that change ships as a **new migration file** `supabase/migrations/047_dryer_hourly_edit_history.sql`. **The exact identifiers matter** (verified against migration 030: function `tg_dryer_v2_hourly`, trigger `trg_dryer_v2_hourly`). The migration skeleton is:

```sql
-- 047_dryer_hourly_edit_history.sql
-- Apply AFTER 030. Scope: ONLY the dryer-hourly trigger function + its trigger.
-- Additive, idempotent, re-runnable. No schema/RLS/realtime/view/unique changes.
-- NOTE on identifiers (do not transpose — current-review Finding 3):
--   source_pk is built from the COLUMN as NEW.log_date::text
--     (v_src_pk := NEW.dryer_type || '|' || NEW.log_date::text || '|' || NEW.shift || '|' || NEW.hour),
--   while the OUTBOX PAYLOAD key is 'date' (jsonb_build_object('date', NEW.log_date, ...)).
--   Both are correct in 030; copy both verbatim from 030 — the column is log_date, the payload key is date.

create or replace function tg_dryer_v2_hourly()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp   -- BYTE-IDENTICAL to 030 (incl. pg_temp)
as $$
  -- … body copied from 030 with the §2.3 fingerprint + payload edits …
  -- (history-length + latest-ts folded into v_fp; hist[] added to payload;
  --  __events folded into v_fp; inner exception wrapper; return NEW)
$$;

-- Re-create the TRIGGER by its REAL name (trg_, not tg_). Dropping by the
-- wrong name would leave the old trigger in place AND add a second one that
-- fires twice per save — so the name must be exactly trg_dryer_v2_hourly.
drop trigger if exists trg_dryer_v2_hourly on dryer_hourly_draft;
create trigger trg_dryer_v2_hourly
  after insert or update on dryer_hourly_draft
  for each row execute function tg_dryer_v2_hourly();
```

- Keep the function `security definer`, inner exception wrapper, unconditional `return NEW` (N4 — sync never blocks a save). **The `search_path` must be byte-identical to migration 030: `set search_path = public, pg_temp`** (Finding 2). This is a `SECURITY DEFINER` function, so `search_path` is security-relevant; dropping `pg_temp` would silently change the function's resolution behavior from what 030 established. The migration promises a copy of 030's function with only the §2.3 fingerprint/payload edits, so every other attribute — language, volatility, `security definer`, and the full `search_path` list — is copied verbatim.
- **Additive and scoped:** touches ONLY the function `tg_dryer_v2_hourly` and the trigger `trg_dryer_v2_hourly`. Does **not** touch `tg_dryer_v2_logs` / `trg_dryer_v2_logs`, QC triggers, `dryer_logs` semantics, the unique constraint, RLS, realtime, or the active view. No backfill needed — pre-feature rows (no `__hist`/`__events`) reproduce the **exact 030 fingerprint**: a never-edited scalar emits its 030 term `v_k=value@<__ts>` with **no** `#<hist_len>` suffix appended (the `#<hist_len>` suffix is only appended when `v_has_hist`), and the `__events` term is **omitted entirely** when the array is absent (§2.3, Finding 1). So a pre-feature row's `v_fp` is byte-identical to 030 and its `event_id` is unchanged → no spurious re-sync of historical rows on deploy. (A scalar that HAS been edited carries `#<hist_len>`, which is exactly the fingerprint change that mints the new edit `event_id`; that only ever affects rows that genuinely changed.)

Migration plan: author `047_…sql` as copy-of-030's function with the §2.3 edits, using the exact `drop trigger if exists trg_dryer_v2_hourly … ; create trigger trg_dryer_v2_hourly …` block above. It is re-runnable (create-or-replace function + drop-if-exists trigger). It is applied in an isolated Supabase project for testing, never production (N1). Header comment states apply-order (after 030) and scope.

---

## 5. Finalized-hour editing — **DECISION NEEDED (user approval)**

A finalized hour has `values.__finalized === true` (set by "Save Log Sheet" / `handleSubmit`). `mergeRemoteHours` skips finalized rows so they are never re-pulled into a blank operator form; Production → Activity ignores the flag and only filters on the 36h `last_saved_at` window.

**Options:**

- **Option A — Edit NOT allowed on finalized hours (recommended).** The UI shows no Edit control once an hour is finalized (the row is no longer rendered in the operator form at all after finalize/reset, since `mergeRemoteHours` skips it). Correction of a finalized hour goes through the existing permanent-record path (`dryer_logs` / Save Log Sheet), not the hourly draft. This keeps the current invariant intact: finalized data is immutable in the draft, `mergeRemoteHours` logic is untouched, Activity is unaffected, and there is no risk of an edit resurrecting a finalized hour into someone's form.
- **Option B — Allow edit of finalized hours.** Would require `mergeRemoteHours` to stop skipping finalized rows (or skip only for the reset-after-submit case), reconcile with the permanent `dryer_logs` record (which the draft edit would NOT update → draft and permanent record diverge), and re-examine Activity reads. This re-opens the finalized invariant and risks divergence between the draft and the permanent log.

**Recommendation: Option A.** It satisfies all requirements without disturbing the finalize/merge/Activity contract, which the scope boundary says must stay behaviorally unchanged. Edit applies to **non-finalized** saved hours only. Requesting user approval before implementing.

---

## 6. Concurrency / last-write-wins — **DECISION NEEDED (user approval)**

The table is cross-device (Day/Night, multiple operators). Two devices could edit the same `(dryer_type, log_date, hour, shift)` row near-simultaneously; an older in-flight save must not silently clobber a newer edit's history.

**Approach (recommended): read-before-write + history-merge-by-ts on Save Changes.** On Save Changes the client:

1. Re-reads the current persisted `values` for this row (`select values, last_saved_at` by identity) immediately before upsert.
2. Computes diffs against the *freshly read* persisted values (not the stale in-memory snapshot). **The no-op gate (§1.4) is evaluated here, against the fresh values.** If, after re-basing, no field differs from the freshly-read values — e.g. another device already applied the operator's intended change — the save is a true no-op: no `__hist` append, no `__events` append, **no upsert at all**, even though the change differed from the operator's stale snapshot. This prevents minting an edit `event_id`/history for a post-merge no-op (AT5, B7).
3. **Merges** `__hist`/`__events` by appending only entries not already present, union-style, then sorts oldest-first by `ts`. Because every entry carries a monotonic ISO `ts` and entries are immutable once written, two concurrent edits converge to the union of their histories rather than one overwriting the other.

   **Dedup key — tie-break by `(ts, value)`, not `ts` alone (current-review Finding 5).** The dedup identity for a `__hist[field]` entry is the pair `(ts, JSON.stringify(v))`, and for an `__events` entry the pair `(ts, type)`. Keying on `ts` alone would, in the astronomically unlikely case of two devices editing the **same field to different values within the same millisecond**, keep only the base entry and silently drop the other device's value. Using `(ts, value)` keeps both distinct same-millisecond entries (they sort adjacently oldest-first; the Sheets/UI render shows both as separate `Previous:` lines). An exact-duplicate replay (same `ts` **and** same `v`) still dedups to one entry, which is the idempotency property we need. This is a deliberate choice, not an oversight: it costs nothing and removes the only way the union-merge could lose a genuine edit.
4. Guards with `last_saved_at`: if the freshly read `last_saved_at` is newer than the snapshot the operator opened edit mode against, re-base the diff on the fresh values (step 2 already does this) so the edit layers on top rather than reverting newer fields.

This is consistent with the existing "last-write-wins per hour" model (migration 018) but upgraded so history is **additive-merged** rather than replaced, which is what prevents silent history loss (B5, D6).

**Explicit scope of the guarantee — flat value vs. history (Finding 5).** The read-before-write window is not a transactional lock: between step 1's `select` and step 3's `upsert`, two devices editing the *same field* can still interleave, and whichever `upsert` lands second wins the **flat current value** — which could be the chronologically *older* edit if its write lands last. We do **not** eliminate that residual race for the flat scalar; eliminating it would require either a row lock or an optimistic version column (rejected below). What the design guarantees instead, and states unambiguously:

- **History is union-preserved and D6-safe.** Because every `__hist`/`__events` entry is immutable and keyed by its ISO `ts`, the merge-by-ts (step 3) takes the **union** of both devices' entries. No edit's history entry is ever lost or overwritten, regardless of upsert ordering. So "an older event cannot silently overwrite a newer value" (D6) holds **for the per-field history**: both the older and the newer values remain in `__hist[field]`, newest-by-`ts` on top, and the Sheets cell rebuilds deterministically from that union. The newer edit is never *lost* — at worst the flat scalar momentarily reflects the older write while the history still shows the newer value as the latest `ts` entry.
- **The flat current value remains last-writer-wins**, matching the pre-existing migration-018 model (which this feature does not tighten). This is acceptable for operator corrections on a single hour and is the same behavior operators already experience today on concurrent per-hour saves.

**Optimistic guard — REQUIRED (user-approved ON).** Step 3 passes the freshly-read `last_saved_at` as an optimistic guard: upsert `… where dryer_hourly_draft.last_saved_at = <freshly read value>`. `last_saved_at` is the **version token** — no new schema column is added. On a zero-row result (another device committed in the read-merge-write window), re-run the read-merge loop, **bounded to 3 attempts**, recomputing diffs + merge each time against the newly-read values. This closes the flat-value race in addition to the history union-merge, so an older in-flight write cannot clobber a newer flat value within the bound.

**Guard-exhaustion behavior (non-destructive, user-mandated).** If the guard still mismatches after the bounded retries, the client MUST surface a **clear, non-destructive conflict response in the UI that keeps the operator's entered values intact** — the row stays editable with the operator's values preserved, an inline conflict message is shown (e.g. "This hour was changed on another device — review and Save Changes again"), and **nothing is overwritten and nothing is written to the DB**. The operator can re-press Save Changes (which re-reads the now-newer base, re-merges history, and re-attempts) or Cancel (discard to the latest persisted snapshot). Under no circumstance is a newer persisted value silently overwritten, and the operator's in-progress input is never discarded automatically.

Alternative considered — **new optimistic version column** (`version int`, reject on mismatch): rejected because it adds a schema column, whereas `last_saved_at` already serves as a monotonic version token with no schema change. The merge-by-ts approach converges automatically for history; the `last_saved_at` guard above achieves flat-value protection without a new column. (User-confirmed: guard ON, `last_saved_at` as the token, no schema change.)

---

## 7. End-to-end synchronization flow (edit)

1. Operator presses Edit on a saved, non-finalized row → fields become editable, Save Changes / Cancel appear (A1–A3).
2. Operator changes one or more fields. Each change stamps that field's `__ts[field] = now ISO` via the existing `stampTs` path; `saved` flips to false.
3. Operator presses Save Changes. Client re-reads persisted `values` (§6) and diffs per field **against the freshly-read values**. If zero diffs **against the fresh values** → no-op, nothing written and no upsert (§1.4, §6 step 2, A9), and the row is returned to a clean non-editing end-state (`saved:true`, `rowEditing[i]=false`, restored from the freshly-read persisted snapshot — §8 "No-op Save Changes end-state") so an edit-then-revert never leaves the row stuck in edit mode — this re-evaluation after re-basing is mandatory, so a change that another device already applied becomes a no-op rather than a spurious edit event. Otherwise, compute one `commitIso` for the whole save (§2.4 / Finding 2). For each still-changed field: set `__ts[field] = commitIso` (the per-field fingerprint invariant, §2.4); seed `__hist[field]` from the old current value if absent (§1.3 / Finding 3), append new `{v, ts: commitIso}`; append exactly one `{type:'edit', ts: commitIso}` to `__events`; merge-by-ts against freshly read history (§6). Upsert the row (same identity, `onConflict dryer_type,log_date,hour,shift`), bumping `last_saved_at`/`updated_at`. **36h-window consequence (Finding 8):** an edit upsert bumps `last_saved_at`, and both `mergeRemoteHours` and Production → Activity filter on `last_saved_at > now − 36h`, so an edit **intentionally re-extends** that hour's 36h visibility/merge window. **Clarification (current-review Finding 4):** the 36h figure is purely the **client-side** query cutoff (the `const cutoff = new Date(Date.now() - 36*60*60*1000)` in `mergeRemoteHours`, verified, and Activity's own read). The DB-side `dryer_hourly_draft_active` view (migration 018) filters on a **24h** `last_saved_at` window and is **not touched** by this feature; it does not participate in the "re-extends the 36h window" reasoning. The two windows are independent and both are left exactly as they are — the "re-extension" is a client-side consequence only. This is acceptable because an edited hour is genuinely active again. It differs from `handleSubmit`, which deliberately does **not** touch `last_saved_at` (to leave Activity's countdown undisturbed on finalize); that difference is preserved — and because finalized hours are not editable (§5, Option A), the finalize semantics the scope boundary protects are untouched by this feature.
4. The upsert fires the `trg_dryer_v2_hourly` trigger (running `tg_dryer_v2_hourly()`) → builds `v_fp` including history length + latest ts → new `event_id` → inserts ONE `dryer_hour` row into `sheets_sync_outbox` with the full `hist` payload (§2). `on conflict (event_id) do nothing` makes it idempotent.
5. `sheets-sync-pull` (via `sheets_sync_claim_batch`) serves the event to the Apps Script; `writeDryerHourRow_` finds the existing sheet row by `H|date|shift|hour`, rewrites only the changed field cells with the stacked history (§3), leaves other cells intact, writes one `setValues`. `sheets-sync-ack` marks it done. Retry/replay is deterministic and idempotent (§2.4, D3–D5).
6. UI: the Timestamp column appends `Edited: <time>` from `__events`; each edited field shows its latest edit time underneath + muted previous values; unchanged fields show nothing (A6–A8).

---

## 8. UI rendering spec (`DryerSection.jsx`)

- **Edit control (A1):** on each row where `row.saved === true` and `!row.__finalized`, render an Edit button alongside the existing Save button. Not rendered on unsaved rows.
- **Edit mode (A2–A3):** per-row boolean state (e.g. `rowEditing[i]`) makes that row's inputs editable and swaps the Save/Edit buttons for Save Changes + Cancel. Fields edit independently.
- **Cancel (A4):** restore the row from the last persisted snapshot (re-read from `form.rows[i]` pre-edit copy); write nothing.
- **Save Changes (A5, A9):** the no-op-aware diff + history-append + merge + upsert described in §6/§7. The commit computes **one** `commitIso = new Date().toISOString()` and applies it to every changed field's `__ts[field]`, every changed field's appended `__hist` entry `ts`, and the single `{type:'edit', ts: commitIso}` appended to `__events` (the shared-commit rule, §2.4 / Finding 2). It preserves `operator_name` unchanged (§1.5a) and leaves `timestamp` untouched. On success, update local `__hist`/`__events`/`__ts`/flat values and set `saved:true` and exit edit mode (`rowEditing[i]=false`).
  - **No-op Save Changes end-state (current-review Finding 2 — binding rule).** `setRow` and `toggleMaintenance` (verified) BOTH set `saved:false` on *any* edit-mode change — including a keystroke the operator later types back to the persisted value, or a maintenance toggle-off-then-on. So after an edit-then-revert the in-memory row is `saved:false` and `rowEditing[i]=true` even though the §1.4/§6 no-op gate correctly decides "zero diffs vs. the freshly-read values → no upsert." The design therefore REQUIRES that a no-op Save Changes (zero diffs vs. the freshly-read persisted `values`, including the post-rebase no-op where another device already applied the operator's change, §6 step 2) produce an **end-state identical to Cancel, with no DB write**: restore `saved:true`, set `rowEditing[i]=false` (exit edit mode so the Edit/💾 controls return and Save Changes/Cancel disappear), and restore the row's field values, `__ts`, `__hist`, and `__events` to the **freshly-read persisted snapshot** (not the pre-edit snapshot the operator opened against — the fresh read is authoritative and may already include another device's edit). This satisfies A9/AT5 for both data (no history/timestamp) **and** control state (the row never gets stuck showing Save Changes/Cancel). The only difference from Cancel is that Cancel restores from the pre-edit local snapshot whereas a no-op Save Changes restores from the freshly-read persisted snapshot; both write nothing to the DB.
- **Timestamp column (A6):** replace the single-badge render (currently `safeForm.rows[i].timestamp`) with a trail built from `__events`: `Original: <fmt> / Edited: <fmt> / …` (each on its own line or `/`-joined, matching existing badge style), falling back to `Original: <timestamp>` for pre-feature rows. Each `__events` ISO is formatted `en-IN` 12h-with-seconds **with `timeZone: 'Asia/Kolkata'`** (§1.3) so it matches the Sheets IST rendering and the legacy string. Still ONE column; no second column added.
- **Per-field latest edit ts (A7):** under a field whose `__hist[field]` length ≥ 2, render a small muted timestamp (latest edit ISO → `en-IN` 12h format **with `timeZone: 'Asia/Kolkata'`**). Previous values rendered as muted/light history (tooltip or expandable list beneath), newest-first.
- **Unchanged field (A8):** `__hist[field]` absent or length 1 → render nothing extra.
- **Maintenance:** change/no-op detection follows the boolean selected-state rule in §1.5 (an off/on re-select of an already-selected option is not a change; its persisted ISO is kept). History is stored as whole-object entries and rendered on the Sheets side by `dryerMaintCellWithHistory_` (§3.2); a genuine maintenance change stamps/clears the toggled option's own ISO as today.
- **Backward compat (N2):** `normalizeForm`-style guards already coerce `__ts`/`maintenance`; add the same coercion for `__hist` (object) and `__events` (array), defaulting to `{}`/`[]`. A missing structure = "original save only."
- **Styling/layout/validation/field order unchanged (A10); identical for ND1/ND2 (A11).**

---

## 9. Files to modify

- **`src/components/DryerSection.jsx`** — add per-row edit state + Edit/Save Changes/Cancel controls; `emptyRow()` gains no new persisted scalar (history lives under `__hist`/`__events` written at save time); add `__hist`/`__events` coercion in the `normalizeForm` path (default `{}` / `[]`); Save Changes performs read-before-write diff, history seed/append, merge-by-ts, and upsert; Timestamp column renders the `__events` trail (IST); per-field latest-edit timestamp + muted previous values render under edited fields. The existing per-hour `saveRow` path must be made history-safe (see §9a) — seed `__events` on first save and preserve any existing `__hist`/`__events`/`__ts` rather than dropping them. See §9a for the exact `saveRow` change.
- **`supabase/migrations/047_dryer_hourly_edit_history.sql`** (new) — `create or replace function tg_dryer_v2_hourly()` with the history-aware fingerprint and `hist` payload (§2.3); then `drop trigger if exists trg_dryer_v2_hourly on dryer_hourly_draft;` followed by `create trigger trg_dryer_v2_hourly … execute function tg_dryer_v2_hourly();` (trigger name `trg_…`, function name `tg_…` — see §4). Idempotent, additive, scoped to the dryer hourly trigger only.
- **`supabase/google_sheets/apps-script/Code.gs`** — add two helpers: `dryerCellWithHistory_` (scalar fields) and `dryerMaintCellWithHistory_` (maintenance object, §3.2); in `writeDryerHourRow_` branch per field: for `maintenance`, use `dryerMaintCellWithHistory_(p.hist.maintenance)` when a history array is present, else the existing `renderDryerMaintenance_(vals[fk])` branch; for scalars, prefer `dryerCellWithHistory_(p.hist[fk])` when present, else existing `dryerCellWithTs_`. No header/column/row changes; QC and `apps-script-thermopack` untouched.

No changes to: QC, Production → Activity calculations, ND1/ND2 selection, other Dryer fields/sections, the bottom-form Save Log Sheet flow, date/shift/hour identification, Sheets headers/column order/structure, other DB sync processes, or `apps-script-thermopack`.

### 9a. Legacy per-hour `saveRow` path — history preservation (A10, B4, D6, AT7)

The existing per-hour Save (💾) must keep working (A10) AND must not silently erase history. Verified: `saveRow` currently builds `values` wholesale from the in-memory row:

```js
const { timestamp: _ts, saved: _sv, ...fields } = row
// …
values: { ...fields, operator_name: savedBy, timestamp: ts }
```

Because `__hist`, `__events`, and `__ts` are ordinary keys ON the row object (loaded from `values` by `mergeRemoteHours`, which spreads `...v`), they ARE captured by `...fields` and therefore survive the destructure — **provided** two things hold, which this design makes explicit requirements:

1. **`normalizeForm`/`emptyRow` must NOT strip `__hist`/`__events`/`__ts`.** `emptyRow()` seeds no new scalar, but `normalizeForm` must coerce `__hist` → plain object (default `{}`), `__events` → array (default `[]`), and keep `__ts` (already handled). A normalize that rebuilt the row from a fixed key list would drop them — it must instead preserve unknown reserved keys. This is the same backward-compat coercion N2 requires.
2. **First-save seeding without clobbering.** On the FIRST `saveRow` for an hour (no existing `__events`), set `__events: [{ type:'save', ts:<ISO> }]`, where that ISO is captured at the **same instant** as the `timestamp` en-IN string (`stamp12hr()`), so the two representations of the original time cannot drift. On a subsequent plain `saveRow` of an already-saved hour, `__events` is **preserved as-is** (not re-seeded, not appended — only Save Changes appends `edit` events). Concretely, `saveRow` computes `const existingEvents = Array.isArray(fields.__events) ? fields.__events : []` and writes `__events: existingEvents.length ? existingEvents : [{ type:'save', ts: nowIso }]`.

   This seeds `__events` only for rows CREATED under this feature. Rows created **before** the feature (saved by the old `saveRow`, which never wrote `__events`) are seeded lazily on their **first edit** by the Finding-3 pre-feature seeding rule in §1.3 — not here — so a legacy row that is only ever re-saved (never edited) via the new `saveRow` also gets a `save` event seeded via the `existingEvents.length ? … : …` branch above using the current save instant as a best-effort original. (A legacy row's true original instant is only reconstructable from its stored `__ts`; §1.3's seed prefers `min(__ts)` on the edit path for that reason.)

**Concurrency applies to `saveRow` too.** A plain per-hour re-save of an already-saved/edited hour is routed through the same read-before-write + history-merge-by-ts commit as Save Changes (§6): re-read persisted `values`, union-merge `__hist`/`__events` by `ts`, then upsert. This prevents the legacy Save path from overwriting a newer edit's history with a stale in-memory row (B4, D6, AT7). The flat current value still follows last-write-wins, matching existing behavior.

Net effect: the legacy Save behavior (same identity, same upsert, same success toast, same error handling) is byte-for-byte unchanged from the operator's perspective; the only additions are seeding `__events` once and preserving/merging history keys inside `values`.

---

## 10. Error handling (per operation)

- **Save Changes re-read (step 1, §6):** on query error → treat as fatal-for-this-action: show the row error, keep the row editable and values intact, do not upsert (same pattern as the existing `saveRow` catch). Recoverable by retry. Logged to the row error UI only (no console secret).
- **Upsert (PostgREST error or thrown transport error):** caught exactly like the existing `saveRow` try/catch — show `rowErrors[i]`, clear the spinner, never touch `form.rows`, leave re-savable. Recoverable.
- **Trigger exception:** wrapped in the existing `exception when others then raise warning` block; returns `NEW` so the operator's save always commits (N4). Non-fatal to the save; the outbox event is simply not queued and can be re-emitted by re-saving. Logged as a Postgres warning.
- **Apps Script cell write failure:** the event is acked as `failed` via `sheets-sync-ack` → `retry_count+1`, back to `pending` until the retry cap (5), then `failed`. Retriable; no duplicate row because the rebuild is in-place + deterministic (D3–D5).
- **Malformed `hist`/`__events` in payload (defensive):** Apps Script falls back to `dryerCellWithTs_` current-value rendering when `hist[fk]` is absent/not an array; the client normalize coerces non-array/non-object to `[]`/`{}`. Non-fatal.

### Input validation (external inputs)

- **Field values (operator input):** optional strings; trimmed for diff; clearing to empty is a valid change. Existing field validation (A10) is unchanged. No length cap beyond existing behavior.
- **`maintenance`:** object with exactly the two known option keys; each value is an ISO string or `''`. Coerced on read; unknown keys ignored.
- **`__hist` / `__events` on read:** `__hist` must be a plain object of arrays of `{v,ts}`; `__events` must be an array of `{type,ts}`. On failure → default to `{}` / `[]` (treated as "original save only"). Owner of this invariant: the client normalize layer (and the trigger only reads via `jsonb_typeof`/`jsonb_array_length`, which are null-safe).
- **Payload `hist` in Apps Script:** validated as a non-empty array before `dryerCellWithHistory_`; else fallback. On failure the cell renders current value only (never throws, never loses the current value).

### Invariant ownership

- **Original timestamp is permanent** — owned by the client Save Changes logic: `__hist[field][0]` is written once (on first edit) and never rewritten; `__events[0]` (`save`) is written once at first save. Reason: only the client knows the original value at first-edit time.
- **Identity `(dryer_type, log_date, hour, shift)`** — owned by the DB unique constraint + the upsert `onConflict`. Unchanged.
- **Idempotency** — owned by the trigger's `event_id` fingerprint + `on conflict (event_id) do nothing`, and by the Apps Script's deterministic rebuild-from-`hist`.
- **Finalized immutability (if Option A)** — owned by the UI (no Edit control) + existing `mergeRemoteHours` skip.

---

## 11. Testability

- **Unit-testable (frontend, Vitest-style):** the diff/no-op detector; the history seed+append+merge-by-ts function; the `__events` trail builder; the Timestamp-column formatter; backward-compat coercion of `__hist`/`__events`. These are pure functions and should be extracted from the component to be testable.
- **Unit-testable (Apps Script, `.mjs` harness like the existing `dryer_row_identity.test.mjs`):** `dryerCellWithHistory_` determinism (same `hist` → same cell string; replay-safe), newest-first ordering; `dryerMaintCellWithHistory_` maintenance-history rendering (current multi-line object + collapsed `Previous:` lines, per-option IST times from the object ISOs); fallback to `dryerCellWithTs_`/`renderDryerMaintenance_` when `hist` absent.
- **Integration (isolated environment only — call out per N1):** the trigger fingerprint behavior (edit → new `event_id`; no-op/replay → same) requires an isolated Supabase project; the end-to-end Sheets cell rewrite requires an isolated Spreadsheet + the pull/ack functions. These cannot be verified by the frontend build and must be tested in an isolated environment before any production use.
- The frontend `npm run build` and available lint/tests are run after implementation to catch regressions (AT9).

---

## 12. Items explicitly needing user approval — RESOLVED (user-approved)

1. **Finalized-hour editing (§5)** — **RESOLVED: Option A — editing is NOT allowed on finalized hours** (`values.__finalized === true`). The `mergeRemoteHours` `__finalized` skip and Production → Activity behavior stay unchanged; finalize semantics are untouched. (User-confirmed.)
2. **Concurrency model (§6)** — **RESOLVED: read-before-write + history-merge-by-ts, AND the `last_saved_at` optimistic guard is ON** (user override of the step's "recommended: off"). Binding behavior:
   - Read current `values` + `last_saved_at` by identity.
   - Union-merge `__hist`/`__events` by the composite dedup keys — `(ts, value)` for `__hist`, `(ts, type)` for `__events` — **sorted oldest-first before fingerprinting**.
   - Compute flat values.
   - **Commit GUARDED on `last_saved_at` still equal to the read value** (optimistic guard; `last_saved_at` is the version token — **no schema column added**).
   - On guard mismatch: **bounded retry** (small bound, e.g. 3) of the read-merge-write loop.
   - If still conflicting after the bound: surface a **CLEAR non-destructive conflict response in the UI that keeps the operator's entered values intact** — never silently overwrite a newer value.

Both decisions are user-confirmed. The rest of the design follows directly from the locked decisions and the requirements.

---

## 13. Responses to design-review findings (current revision)

This revision addresses every finding in the latest `dryer-edit-history-design-review.json` (verdict CHANGES_REQUESTED: 0 HIGH, 2 MEDIUM, 2 NIT). The load-bearing facts were re-verified against source before editing: migration 030 builds `v_ts` **only inside** the `if nullif(trim(coalesce(NEW.values->>v_k,'')),'') is not null` branch (so a cleared field gets no `ts[v_k]` under a literal copy — the basis of Finding 1); `DryerSection.jsx` — `setRow` and `toggleMaintenance` **both unconditionally set `saved:false`** on any change (the basis of Finding 2); `source_pk` is assembled from the column `NEW.log_date::text` while the payload key is `date` (the basis of Finding 3); `renderDryerMaintenance_` returns `''` for an all-deselected state (the basis of Finding 4).

1. **[MEDIUM] Payload `ts[v_k]` not populated for a cleared-but-edited field (030's `v_ts` growth is conditional on a non-empty value) — ADDRESSED.** §2.3 now states explicitly that whenever a field emits because `v_has_hist` (including the cleared case), the trigger SHALL also grow `v_ts := v_ts || jsonb_build_object(v_k, coalesce(v_tsobj->>v_k,''))` unconditionally on the value, so `p.ts[v_k]` is always present for any field in `p.values`/`p.hist` and the payload's `ts` object never diverges from its 030 contract. A one-line reader note was added: the history renderer reads `hist[].ts` and `p.ts[v_k]` is only the never-edited backward-compat fallback used by `dryerCellWithTs_`.
2. **[MEDIUM] No-op Save Changes UI end-state unspecified (`setRow`/`toggleMaintenance` flip `saved:false`, so edit-then-revert leaves the row stuck in edit mode) — ADDRESSED.** §8 now specifies the binding "No-op Save Changes end-state" rule: a no-op Save Changes (zero diffs vs. the freshly-read values, including the post-rebase no-op from §6 step 2) SHALL restore `saved:true`, set `rowEditing[i]=false` (exit edit mode), and restore the row's field values/`__ts`/`__hist`/`__events` to the freshly-read persisted snapshot — an end-state identical to Cancel — with no DB write. §1.4 and §7 step 3 were updated to cross-reference this rule so the no-op path is consistent everywhere.
3. **[NIT] `source_pk` uses column `log_date` while payload key is `date`; prose mixed the two — ADDRESSED.** The §4 migration skeleton now carries an explicit note: `source_pk` uses `NEW.log_date::text`; the payload key is `date`; copy both verbatim from 030, do not transpose. §2.1's prose was also tightened to name `log_date` for source_pk and note the separate `date` payload key.
4. **[NIT] `dryerMaintCellWithHistory_` `(none)` sentinel for a prior all-deselected maintenance state was an unspecified user-facing string — ADDRESSED.** §3.3 now confirms `(none)` is the intended rendering for a prior nothing-selected maintenance state (kept so a selected → deselected-all → reselected transition is not hidden) and adds a concrete three-entry example showing the `Previous: (none)` line. It is the one new user-facing string this feature introduces.

### Prior revision round (retained for traceability)

The round below was a **previous** `dryer-edit-history-design-review.json` (verdict CHANGES_REQUESTED: 1 HIGH, 2 MEDIUM, 2 NIT). Its fixes are incorporated throughout §§1–12 and are retained unchanged; the inline "Finding N" labels in §§1–9 refer to **this** prior numbering (kept so the in-body annotations stay meaningful). The load-bearing facts were re-verified against source before those edits: migration 030 builds `v_fp` by string concatenation and sets `event_id = md5('dryer_hour|' || v_src_pk || '|' || md5(v_fp))` with `source_pk = dryer_type|log_date|shift|hour`, and emits **no** `__events` term (confirmed — 030 only folds scalar `key=value@<ts>;` and `maintenance=<obj>;`); `DryerSection.jsx` — `stampTs` returns `new Date().toISOString()` **fresh on every keystroke** when `was !== now` and `saveRow` writes `timestamp: stamp12hr()` (a browser-local, time-only en-IN string), `__ts` per-field ISO, and currently **no** `__events`; `mergeRemoteHours` uses a **36h** client cutoff (`Date.now() - 36*60*60*1000`) while migration 018's `dryer_hourly_draft_active` view is **24h**.

1. **[HIGH] `__events` fingerprint term not null-safe; corrupts `event_id` for rows without `__events` — ADDRESSED.** §2.3 is rewritten. The stated backward-compat intent is now explicit: **the `__events` term is OMITTED ENTIRELY when the array is absent**, so a pre-feature / un-migrated row reproduces the EXACT 030 fingerprint and its `event_id` is byte-identical to before this feature (no NULL `v_fp`, no spurious re-sync — satisfying N2 for real this time). The term is appended only inside `if v_events is not null then …` using `jsonb_array_length(v_events)::text` and `coalesce(v_events->-1->>'ts','')`. §2.3's per-field term was also corrected so the `#<hist_len>` suffix is appended **only when `v_has_hist`** — a never-edited scalar folds exactly the 030 term `v_k=value@<ts>;`, so pre-feature rows match 030 byte-for-byte. §4's backward-compat paragraph was rewritten to state this precisely (previously it wrongly claimed `hist_len = 0` was folded for pre-feature rows, which would have changed their fingerprint).
2. **[MEDIUM] Single Save Changes must share ONE commit timestamp across all changed fields and the one edit event — ADDRESSED.** §2.4 adds the binding "single shared commit timestamp" rule: compute `commitIso = new Date().toISOString()` exactly once per Save Changes (after the §6 re-read); for every changed field set `__ts[field] = commitIso`, append `{v, ts: commitIso}` to `__hist[field]`, and append exactly one `{type:'edit', ts: commitIso}` to `__events`; maintenance keeps its per-option ISO inside `v` but the entry-level `ts` is `commitIso`. §1.6(d), §7 step 3, and §8 Save Changes were updated to reference the single `commitIso`, making AT3 ("exactly one `Edited:`") and §1.6(d) ("both fields = 11:00:00.000Z, one edit event") reproducible and removing the two-readings ambiguity.
3. **[MEDIUM] First edit of a pre-feature row has no defined source for `__events[0]` — ADDRESSED.** §1.3 adds the binding "pre-feature row seeding on first EDIT" rule: when `__events` is absent on the Save-Changes (and merge, and legacy `saveRow`) path, synthesize `__events = [{type:'save', ts: rowSeedIso}]` **before** appending the edit, where `rowSeedIso = min(Object.values(values.__ts))` if any `__ts` exist, else best-effort `Date.parse(values.timestamp)`, else `commitIso`; and seed `__hist[field][0] = {v: <old current>, ts: values.__ts[field] or rowSeedIso}`. §9a was updated to clarify it seeds only feature-created rows and that legacy rows are seeded lazily by §1.3's rule on first edit, so no path can append an `edit` without first establishing the `save` original.
4. **[NIT] DB 24h view vs client 36h window never reconciled — ADDRESSED.** §7 step 3 now states explicitly that the 36h figure is the client-side `mergeRemoteHours`/Activity query cutoff, that the untouched `dryer_hourly_draft_active` view remains 24h and does not participate in the "re-extends the 36h window" reasoning, and that the two windows are independent and both left as-is.
5. **[NIT] merge-by-ts dedup can collapse two distinct same-millisecond same-field edits — ADDRESSED.** §6 step 3 now specifies the dedup identity as the composite `(ts, value)` for `__hist` entries and `(ts, type)` for `__events` entries, not `ts` alone, so two same-millisecond different-value edits on one field are both kept while an exact-duplicate replay still dedups to one. §2.4's canonical-order invariant was updated to match. Documented as a deliberate choice.

The two decisions surfaced for user approval (§5 finalized-hour editing → **Option A: edit not allowed on finalized hours**; §6 concurrency → **read-before-write + history-merge-by-`(ts,value)`**, plus the optional `last_saved_at` optimistic guard) are well-framed and are not themselves findings; they still require explicit approval before implementation.

### Note on prior revisions' responses

Even-earlier review rounds (trigger-name mismatch; `search_path` pinning; cleared-to-empty field propagation; maintenance deselect-all; the flat-value vs. history last-write-wins scope; the `__events` canonical-order client invariant; maintenance-history renderer; maintenance no-op semantics; no-op re-base ordering; the `__ts` bump invariant; `operator_name`/`remarks` membership; ISO example format; render timezone; first-save `__events` seeding; legacy `saveRow` rebuild) were addressed in previous revisions and remain incorporated throughout §§1–12. Those changes are retained unchanged.

**On inline "Finding N" labels (label-scheme note).** Two numbering schemes coexist in the body and must not be conflated:
- **Unprefixed** labels — plain `(Finding 1)`, `(Finding 2)`, … `(Finding 8)` — that appear inline in §§1–9 refer to the **prior** review round documented in the numbered list immediately above this note (and, for Findings 5/8 in §6/§7, to an even-earlier round's numbering). They are kept so the in-body annotations stay meaningful.
- **Prefixed** labels — `(current-review Finding 1)` through `(current-review Finding 4)` — refer to the **current** review round documented at the top of §13 ("Responses to design-review findings (current revision)"): (1) unconditional `v_ts` growth, (2) no-op Save Changes end-state, (3) `log_date`/`date` source_pk note, (4) maintenance `(none)` sentinel.
