# Requirements — Dryer Operator Hourly Log: Edit + Per-Field History

## Summary

Add EDIT functionality to the **Dryer Operator hourly log table only** so a previously saved hour can be re-opened, individual field values changed, and the change persisted. Each successful edit must record a per-field history (previous values + their timestamps) and a row-level timestamp trail, persisted in Supabase inside the existing `dryer_hourly_draft.values` JSONB column, and reflected in Google Sheets by rewriting only the edited field cells. Both dryers — New (ND1 / `dryer_type` `'new'`) and Old (ND2 / `dryer_type` `'old'`) — behave identically.

The change is confined to the hourly log table of the Dryer Operator section. No other Dryer field, section, tab, or subsystem is touched.

### History model (decided, not open)
History lives as JSONB inside the existing `dryer_hourly_draft.values` column — **not** a dedicated history table. This preserves the existing `(dryer_type, log_date, hour, shift)` identity + upsert, the single sync trigger path, the outbox/ack plumbing, and the Apps Script read path, and avoids a new table, new RLS, and a second trigger.

### Technology stack (locked by existing repo)
Vite + React (JSX) frontend (`src/components/DryerSection.jsx`); Supabase Postgres with SQL migrations in `supabase/migrations/` (latest 046); `sheets_sync_outbox` + Edge Functions (`sheets-sync-pull`, `sheets-sync-ack`) + claim-batch idempotency; one shared Google Apps Script (`supabase/google_sheets/apps-script/Code.gs`) that also serves QC. One-way Supabase → Google Sheets sync.

### Scope boundary (what this feature is NOT)
Out of scope, must remain byte-for-byte behaviorally unchanged: QC records/tabs; Production → Activity calculations and its 36h window read; the Dryer bottom form (`dryer_logs` / "Save Log Sheet" / `dryer_form` event / "… – Form" tabs); calibration block; blower bar; ND1/ND2 selection logic; date/shift/hour identification; the existing new-row per-hour Save; Sheets headers/column order/structure; all other DB sync processes.

---

## Functional Requirements (EARS-style, grouped by layer)

### A. UI — Dryer Operator hourly log table (`src/components/DryerSection.jsx`)

- A1. The system SHALL render an **Edit** control on every hourly row that is in the saved state (`row.saved === true`), and SHALL NOT render it on an unsaved row.
- A2. WHEN the operator activates Edit on a saved row, the system SHALL make that row's hourly fields editable in place and present **Save Changes** and **Cancel** controls for that row.
- A3. WHILE a row is in edit mode, the system SHALL allow each hourly field to be edited independently of the others.
- A4. WHEN the operator activates Cancel, the system SHALL discard all unsaved edits to that row and restore the field values, the per-field timestamp display, and the row timestamp trail to their pre-edit persisted state, creating no history entry and no edit timestamp.
- A5. WHEN the operator activates Save Changes, the system SHALL update the **same** `dryer_hourly_draft` record for that `(dryer_type, log_date, hour, shift)` and SHALL NOT create a new row and SHALL NOT modify any other hour.
- A6. The system SHALL preserve the existing single per-hour **Timestamp** column. It SHALL display the ORIGINAL save time and every subsequent successful EDIT time for that row in chronological order (e.g. `Original: 08:05:10 AM / Edited: 09:20:15 AM / Edited: 10:15:30 AM`), formatted as 12-hour AM/PM with seconds using the existing IST `en-IN` convention. The system SHALL NOT add a second timestamp column.
- A7. For a field whose value changed in a successful edit, the system SHALL display that field's LATEST edit timestamp beneath its current value, and SHALL make its previous value(s) with their timestamps available as history in a muted / light style.
- A8. For a field that was NOT changed, the system SHALL display NO timestamp beneath it and SHALL create no history for it.
- A9. WHEN the operator activates Save Changes with no field actually changed from the persisted values, the system SHALL perform a true no-op: no edit timestamp appended to the row trail, no per-field history entry, and no change to the stored record. Merely entering or leaving edit mode SHALL likewise create no history and no timestamp.
- A10. The system SHALL preserve the existing new-row per-hour Save behavior, the existing styling, layout, field order, and field validation for the hourly table.
- A11. The system SHALL apply A1–A10 identically for `dryer_type` `'new'` (ND1) and `'old'` (ND2).

### B. Supabase — table, JSONB shape, trigger (`dryer_hourly_draft`, `tg_dryer_v2_hourly`)

- B1. The system SHALL keep the existing `dryer_hourly_draft` record identifier and the unique constraint `(dryer_type, log_date, hour, shift)` and the existing upsert-on-conflict behavior.
- B2. The system SHALL persist, inside `values` (JSONB), for the hourly fields: the current value per field; the original save timestamp (permanently, never overwritten); each field's previous values with their timestamps; and each successful edit timestamp — as independent per-field histories.
- B3. The system SHALL NOT create a history entry or timestamp for a field that was not changed during a given save/edit.
- B4. The system SHALL persist this history durably in the database so it survives page reload, logout/login, and app restart (it SHALL NOT be React-state-only or localStorage-only).
- B5. The system SHALL protect against silently overwriting a newer stored value with an older edit under concurrent edits (last-write-wins protection / conflict detection — mechanism to be specified by the design).
- B6. The edit path SHALL continue to emit exactly ONE `dryer_hour` outbox event per successful save via the existing `tg_dryer_v2_hourly` trigger, and the trigger SHALL carry enough of the per-field history in the payload for the Apps Script to rebuild edited cells.
- B7. The trigger's `event_id` fingerprint SHALL change when a genuine edit occurs (so a new sync event is produced) and SHALL remain identical for a no-op re-save and for a replay of the same state (so `on conflict (event_id) do nothing` dedups).
- B8. IF a schema or migration change is required, it SHALL be a safe, additive, re-runnable migration (new file after 046) that preserves existing rows, RLS policies, the unique constraint, the realtime publication, and the `dryer_hourly_draft_active` view.
- B9. The system SHALL apply B1–B8 identically for ND1 and ND2, keeping their records separate.

### C. Apps Script / Google Sheets (`writeDryerHourRow_` and helpers in `Code.gs`)

- C1. The system SHALL store each field's value and its timestamp TOGETHER in the one existing cell for that field; there is no separate timestamp column in Sheets.
- C2. WHEN a field has been edited, the system SHALL rewrite that field's cell so the current value with its edit timestamp appears on top, followed by `Previous: <old value> / <old timestamp>` lines beneath, ordered newest-first, and SHALL never lose the original value/timestamp.
- C3. The system SHALL NOT rewrite or re-timestamp the cell of a field that was not changed in the event.
- C4. The system SHALL update the EXISTING sheet row in place, keyed by the stable composite row key already used (`H|date|shift|hour`), and SHALL NOT append a row, duplicate a row, or clear-and-rebuild the sheet for an edit.
- C5. The system SHALL preserve the existing Sheets headers, column order, and structure, and SHALL NOT add columns or extra rows.
- C6. All timestamps written to Sheets SHALL be the website/DB-recorded times, never derived from the Sheets upload time or Apps Script execution time.
- C7. The system SHALL apply C1–C6 identically for the "New Dryer" and "Old Dryer" tabs, and SHALL leave QC tabs and the Dryer "… – Form" tabs untouched.

### D. Sync + idempotency (reuse existing outbox / event_id / ack / claim-batch)

- D1. The system SHALL reuse the existing `sheets_sync_outbox`, `event_id` fingerprint dedup, the `sheets-sync-ack` acknowledgement, and `sheets_sync_claim_batch` mechanisms with no new sync plumbing.
- D2. WHEN a first save occurs, the system SHALL create/populate the sheet row; WHEN an edit occurs, it SHALL update the same row with the edited cells (current value + latest edit timestamp + full previous history) and leave unchanged cells untouched; and in all cases the original timestamp SHALL be preserved.
- D3. IF a sync event is retried, the system SHALL NOT create a duplicate sheet row.
- D4. IF an event is replayed, the system SHALL NOT duplicate history within a cell.
- D5. IF a sync attempt fails, the event SHALL remain retriable (within the existing retry cap).
- D6. The system SHALL ensure an older event cannot silently overwrite a newer value in the sheet.
- D7. The system SHALL keep ND1 and ND2 events separate and SHALL leave QC and all other sync unaffected.

---

## Non-Functional Requirements

- N1. Safety: no push, no deploy, no execution against production Supabase or the production Google Sheet during development or testing. DB-trigger and Apps Script behavior that cannot be verified by the frontend build must be called out for isolated-environment testing.
- N2. Backward compatibility: records saved before this feature (no history keys in `values`) SHALL render and edit without error; the UI and trigger SHALL treat a missing history structure as "original save only."
- N3. The outbox payload for a single edited hour SHALL remain a single row-level event (no per-cell event fan-out), preserving the current one-`setValues`-per-row write model.
- N4. The sync SHALL never block or fail an operator's Supabase save (trigger stays `SECURITY DEFINER`, exception-wrapped, returns `NEW`).

---

## Acceptance Criteria

Mapped to the user's Acceptance Tests 1–9. Each is specific and testable.

1. **Initial save (AT1).** Saving a new hour creates one `dryer_hourly_draft` row keyed on `(dryer_type, log_date, hour, shift)`; the Timestamp column shows `Original: <HH:MM:SS AM/PM>`; each entered field cell in Sheets shows its value + its original timestamp; no `Previous:` lines appear.
2. **Edit one field (AT2).** Editing exactly one field and Save Changes: the record is updated in place (same row, same key); only that field shows a latest-edit timestamp underneath in the UI and a muted previous value; the Timestamp column appends one `Edited: <time>`; in Sheets only that one cell is rewritten to current-value+edit-time on top and `Previous: <old>/<old ts>` beneath; all other cells byte-unchanged.
3. **Edit multiple fields (AT3).** Editing several fields in one Save Changes updates each edited field's history independently and appends exactly ONE `Edited:` entry to the row Timestamp trail; untouched fields gain no timestamp and no history.
4. **Multiple sequential edits (AT4).** Three successive edits of a field produce, in order, current value on top then previous entries newest-first in the Sheets cell; the UI shows the latest edit time under the value with earlier values available as muted history; the original timestamp is still present and is the oldest entry; the row Timestamp column reads `Original … / Edited … / Edited … / Edited …` chronologically.
5. **No-op edit (AT5).** Opening edit mode and pressing Save Changes with no value changed, or cancelling, produces no new row-timestamp entry, no per-field history entry, no changed stored value, and no new distinct outbox `event_id` (dedup via existing conflict rule).
6. **Duplicate prevention / retry & replay (AT6).** A retried sync event creates no duplicate sheet row; a replayed event duplicates no history lines inside any cell; a genuine edit yields a new `event_id` while an identical state re-emit dedups; an older event cannot overwrite a newer value.
7. **Persistence across reload + logout (AT7).** After reload and after logout/login and app restart, the full per-field history and the row Timestamp trail are intact (sourced from `dryer_hourly_draft.values`, not client state).
8. **Both dryers (AT8).** AT1–AT7 hold identically for ND1 (`'new'`) and ND2 (`'old'`); their records and sheet tabs stay separate and never cross-contaminate.
9. **Regression (AT9).** QC records/tabs, Production → Activity calculations, ND1/ND2 selection, other Dryer fields/sections, the bottom-form "Save Log Sheet" flow, date/shift/hour identification, and the existing new-row per-hour Save behave exactly as before; Sheets headers/column order/structure unchanged; the frontend build and available checks pass.

---

## Open Decision Points (to be resolved by the design step — framed, not resolved here)

- **(a) `values` JSONB shape.** Define the exact per-field history structure and the row-level edit-event list inside `values` — e.g. how current value, original timestamp, the ordered list of `{value, ts}` previous entries per field, and the chronological row timestamp trail are keyed — while coexisting with the existing flat field keys, `operator_name`, `timestamp`, `__ts`, and `__finalized`. Must be backward-compatible with pre-feature rows (N2).
- **(b) Trigger fingerprint / `event_id`.** Decide how `tg_dryer_v2_hourly` computes the fingerprint so that a real edit yields a NEW `event_id` (new sync) while a no-op re-save and a replay produce the SAME `event_id` (dedup), and what subset of the per-field history the payload carries so the Apps Script can rebuild edited cells.
- **(c) Apps Script cell rebuild spec.** Specify precisely how an edited cell is composed (current value + edit timestamp on top, `Previous: <old>/<old ts>` newest-first beneath), how an unchanged cell is detected and left untouched, how in-place row matching by `H|date|shift|hour` is preserved, and how idempotent rebuild-from-payload avoids duplicated `Previous:` lines on replay.
- **(d) Migration need.** Determine whether a new additive migration (after 046) is required at all (the shape may be write-side only), and if so what it does (e.g. backfill/normalize, documentation) while preserving the unique constraint, RLS, realtime, and the active view.
- **(e) Finalized hours.** Decide whether an hour already marked `values.__finalized === true` (submitted via "Save Log Sheet") is editable, and if so how an edit reconciles with `mergeRemoteHours` skipping finalized rows and with Production → Activity's read — or whether edit is restricted to non-finalized hours.
- **(f) Concurrency / last-write-wins.** Define the protection against an older edit clobbering a newer stored value under concurrent multi-device editing (e.g. optimistic version/updated_at check, merge-on-save, or read-before-write), consistent with the existing cross-device merge model.

---

## Assumptions

- "Edited field" means a field whose trimmed persisted value differs from the trimmed new value on Save Changes; clearing a field to empty counts as a change.
- The row Timestamp trail and per-field edit timestamps are recorded at Save-Changes time on the client (same `stamp12hr` / ISO convention already used), consistent with the existing "never use Sheets upload time" rule.
- "History available as muted style" in the UI (A7) is a display affordance (e.g. tooltip/expand); the design chooses the exact presentation, but the underlying data must carry full per-field history.
- Edit applies only to the hourly table fields enumerated in `emptyRow()` that are already synced (the trigger's hourly key allow-list), including `maintenance`; display-only/bookkeeping keys (`timestamp`, `saved`, `__ts`, `__finalized`) are not independently editable fields.
