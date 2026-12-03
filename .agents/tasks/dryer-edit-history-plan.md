# Implementation Plan — Dryer Operator Hourly Log: Edit + Per-Field History

Derived from the APPROVED design (`dryer-edit-history-design.md`), requirements
(`dryer-edit-history-requirements.md`), and approval note
(`dryer-edit-history-approval.md`: Decision 7 = Option A, finalized hours NOT
editable; Decision 8 = read-before-write + history-merge-by-ts with
`last_saved_at` optimistic guard ON, bounded retry of 3, non-destructive
conflict UI).

The JSONB shape in `dryer_hourly_draft.values` is the single contract binding
all four layers. It MUST stay identical across the frontend writer, the trigger
fingerprint/payload, and the Apps Script reader:

- `values[field]` — flat current value (unchanged contract, source of truth).
- `values.__ts[field]` — ISO of the current value.
- `values.__hist[field]` — array of `{v, ts}`, oldest-first; only for fields
  edited at least once. `maintenance` stores whole-object `v`.
- `values.__events` — array of `{type, ts}` oldest-first; `type` ∈ `save|edit`.
- `values.__finalized`, `values.operator_name`, `values.timestamp` — preserved.

Project facts discovered during exploration:
- Build: `npm run build` (Vite 6). No JS unit-test framework is installed.
- Existing unit tests are self-contained `node *.test.mjs` harnesses under
  `supabase/google_sheets/apps-script/` that MIRROR (not import) the logic
  (`dryer_row_identity.test.mjs`, `dryer_form_normalize.test.mjs`).
- Migrations are SQL-Editor-only, applied by hand in order (no CLI runner); the
  next file is `047`. 030 defines function `tg_dryer_v2_hourly()` + trigger
  `trg_dryer_v2_hourly` with `set search_path = public, pg_temp`.
- Trigger/DB and end-to-end Sheets behavior CANNOT be verified by the frontend
  build and MUST be tested in an isolated Supabase project + isolated
  Spreadsheet (N1 — no push/deploy, no production touch).

---

- [ ] 1. Extract pure history/diff/format helpers into a new importable module so they can be unit-tested without React/JSX.
      Create `temps`/`trim`-based pure functions: `computeRowDiff(base, next)` (per-field no-op detection incl. maintenance boolean-selected-state rule §1.4/§1.5, "changed includes clearing to empty"); `seedLegacyHistory(values, commitIso)` (§1.3 pre-feature seeding: `__events[0]` from `min(__ts)`→`Date.parse(timestamp)`→`commitIso`, and `__hist[field][0]` from `__ts[field]`→rowSeed); `applyEdit(base, changedFields, commitIso)` (one shared `commitIso`, set `__ts[field]=commitIso`, append `{v,ts}` to `__hist[field]`, append exactly one `{type:'edit',ts:commitIso}` to `__events`, preserve `operator_name`); `mergeHistoryByTs(a, b)` (union sorted oldest-first, dedup key `(ts, JSON.stringify(v))` for `__hist`, `(ts, type)` for `__events` — §6 Finding 5); `buildEventsTrail(__events)` (→ `Original:/Edited:` strings, IST `Asia/Kolkata` en-IN 12h-with-seconds); `latestFieldEditIso(__hist, field)` (ts when length≥2 else null); `coerceHistory(values)` (`__hist`→{}, `__events`→[] — N2). Keep them framework-free (no React import) so a `.mjs` harness can import them.
      Files: `src/components/dryerHistory.js` (new)
      Verify: `npm run build` succeeds (module compiles and is importable).

- [ ] 2. Add a unit-test harness for the extracted helpers, mirroring the existing `.mjs` pattern.
      Cover: no-op detection (scalar + maintenance off/on re-select = no change, keeps persisted ISO); clearing to empty counts as change; single-commitIso across a multi-field edit (§1.6(d) → one `edit` event, both fields share ts); legacy seeding produces `__events[0]` and `__hist[field][0]`; `mergeHistoryByTs` union + `(ts,value)` dedup keeps two same-ms different-value edits but dedups exact replay; `buildEventsTrail` formats IST; backward-compat coercion of absent `__hist`/`__events`.
      Files: `src/components/dryerHistory.test.mjs` (new; import from `dryerHistory.js`)
      Verify: `node src/components/dryerHistory.test.mjs` exits 0, all assertions pass.

- [ ] 3. Wire edit mode into DryerSection: per-row edit state, Edit/Save Changes/Cancel controls, and `normalizeForm` history coercion.
      Add `rowEditing` state (per-row boolean). Render an Edit button beside the existing 💾 on rows where `row.saved === true && !row.__finalized` (A1, §5 Option A); in edit mode swap to Save Changes + Cancel (A2–A3). Cancel restores from a pre-edit local snapshot, writes nothing (A4). Extend `normalizeForm` per-row coercion to preserve/default `__hist` (object `{}`) and `__events` (array `[]`) without stripping them (§8, §9a item 1). Do not change `emptyRow()` persisted scalars.
      Files: `src/components/DryerSection.jsx`
      Verify: `npm run build` succeeds; Edit control appears only on saved, non-finalized rows (manual render check in dev build acceptable since no component test runner exists).

- [ ] 4. Implement the Save Changes commit path (read-before-write, no-op gate, history append/merge, guarded upsert, bounded retry, conflict UI).
      On Save Changes: re-read persisted `values` + `last_saved_at` by identity (§6 step 1); diff against the FRESH values using `computeRowDiff`; if zero diffs → true no-op: NO upsert, restore row to clean non-editing end-state identical to Cancel but from the freshly-read persisted snapshot (`saved:true`, `rowEditing[i]=false`, reset values/`__ts`/`__hist`/`__events`) (§1.4, §8 no-op end-state, A9/AT5). Otherwise compute one `commitIso`, run `seedLegacyHistory` if `__events` absent, `applyEdit`, `mergeHistoryByTs` against fresh history; upsert with `onConflict dryer_type,log_date,hour,shift` GUARDED on `last_saved_at = <freshly read>`; on zero-row result re-run the read-merge-write loop bounded to 3; on exhaustion show non-destructive inline conflict message keeping operator values intact, write nothing (§6 guard-exhaustion). Preserve `operator_name` and `timestamp` untouched. Reuse the existing `saveRow` try/catch error handling (§10). Edit upsert bumps `last_saved_at` (re-extends client 36h window — intended, §7 step 3).
      Files: `src/components/DryerSection.jsx`
      Verify: `npm run build` succeeds. Depends on items 1 and 3.

- [ ] 5. Make the legacy per-hour `saveRow` path history-safe (seed on first save, preserve+merge on re-save).
      In `saveRow`, keep `__hist`/`__events`/`__ts` captured via `...fields` (they survive the destructure). On first save of an hour seed `__events: [{type:'save', ts: nowIso}]` captured at the same instant as the `stamp12hr()` string; on a re-save preserve existing `__events` (`existingEvents.length ? existingEvents : [seed]`) — never append `edit` here (§9a item 2). Route a re-save of an already-saved/edited hour through the same read-before-write + `mergeHistoryByTs` commit (§9a "Concurrency applies to saveRow too") so a stale in-memory row never overwrites newer history. Operator-facing behavior (same identity, upsert, toast, error handling) stays byte-for-byte unchanged.
      Files: `src/components/DryerSection.jsx`
      Verify: `npm run build` succeeds. Depends on items 1 and 4 (shared commit helper).

- [ ] 6. Render the Timestamp column trail, per-field latest-edit timestamp, and muted previous values.
      Replace the single `safeForm.rows[i].timestamp` badge with `buildEventsTrail(__events)` → `Original: … / Edited: … / …` (IST `Asia/Kolkata`), falling back to `Original: <timestamp>` for pre-feature rows; still ONE column, no second column (A6). Under each field whose `__hist[field]` length ≥ 2, render a small muted latest-edit timestamp (IST) and expose previous values newest-first as muted/light history (tooltip or expandable) (A7). Fields with no `__hist` or length 1 render nothing extra (A8). Keep styling/layout/field order unchanged (A10); identical for ND1/ND2 (A11).
      Files: `src/components/DryerSection.jsx`
      Verify: `npm run build` succeeds. Depends on items 1, 3, 4.

- [ ] 7. Author migration 047 — history-aware `tg_dryer_v2_hourly()` trigger function + re-create its trigger.
      Create `047_dryer_hourly_edit_history.sql` as a `create or replace function tg_dryer_v2_hourly()` copied from 030 with ONLY the §2.3 edits, keeping `security definer` and `set search_path = public, pg_temp` BYTE-IDENTICAL (§4). Edits: per scalar field compute `v_hist := NEW.values->'__hist'->v_k`, `v_has_hist := jsonb_typeof(v_hist)='array' and jsonb_array_length(v_hist)>0`; emit when non-empty value OR `v_has_hist`; fold term `v_k=value@<__ts>` and append `#<hist_len>` ONLY when `v_has_hist`; grow `v_ts` UNCONDITIONALLY for every emitted field (current-review Finding 1); add `hist[v_k]=v_hist` to payload when `v_has_hist`. Maintenance: `v_mhist`/`v_mhas` analogues, emit when any option non-empty OR `v_mhas`, append `#<len>` only when `v_mhas`, attach `hist.maintenance`. Fold `__events` term ONLY when array present via `v_events` local (`if v_events is not null then v_fp := v_fp || '__events=' || jsonb_array_length(v_events)::text || '@' || coalesce(v_events->-1->>'ts','') || ';'`) so pre-feature rows reproduce the EXACT 030 fingerprint. Keep `event_id = md5('dryer_hour|' || v_src_pk || '|' || md5(v_fp))`; `source_pk` from column `NEW.log_date::text`; payload key `date` (do NOT transpose — current-review Finding 3). Then `drop trigger if exists trg_dryer_v2_hourly on dryer_hourly_draft;` + `create trigger trg_dryer_v2_hourly after insert or update on dryer_hourly_draft for each row execute function tg_dryer_v2_hourly();`. Header comment: apply after 030, scope = dryer hourly trigger only, idempotent/re-runnable. Do NOT touch `tg_dryer_v2_logs`, QC triggers, unique constraint, RLS, realtime, or the active view.
      Files: `supabase/migrations/047_dryer_hourly_edit_history.sql` (new)
      Verify (isolated env only — N1): in an isolated Supabase project, apply 018→030→047 in order; run the fingerprint checklist in item 9 (edit → new `event_id`; no-op/replay → same; pre-feature row `event_id` byte-identical to pre-047). Cannot be verified by the frontend build.

- [ ] 8. Add the Apps Script history-aware cell renderers and branch `writeDryerHourRow_` to use them.
      Add `dryerCellWithHistory_(hist)` (scalar; newest-first: current `coalesce_(v) + '\n' + renderFieldTs_('qc_fg', ts)` then `Previous: <v> / <ts>` lines, `FG_SIEVE_LINE_SEP` separator) and `dryerMaintCellWithHistory_(hist)` (maintenance object; current entry via `renderDryerMaintenance_` verbatim, each prior entry one collapsed `Previous: …` line using that object's own per-option ISOs, `Previous: (none)` for a prior all-deselected state — §3.2, §3.3). In `writeDryerHourRow_`, for each `DRYER_V2_HOURLY_COLS` field put the `p.hist[fk]` presence test FIRST (before the `vals[fk]` non-empty test) so a cleared field is still rewritten from history: maintenance → `dryerMaintCellWithHistory_(p.hist.maintenance)` when the array is present else existing `renderDryerMaintenance_(vals[fk])`; scalars → `dryerCellWithHistory_(p.hist[fk])` when present, else existing `dryerCellWithTs_(vals[fk], ts[fk])` when value non-empty, else leave cell untouched (C3). Keep in-place match by `H|date|shift|hour`; no header/column/row changes (C4,C5); QC and thermopack untouched (C7).
      Files: `supabase/google_sheets/apps-script/Code.gs`
      Verify: `node supabase/google_sheets/apps-script/dryer_cell_history.test.mjs` exits 0 (see item below). Depends on the payload shape from item 7.

- [ ] 9. Add an Apps Script unit-test harness for the cell renderers, mirroring the existing `.mjs` self-contained pattern.
      Mirror `dryerCellWithHistory_`/`dryerMaintCellWithHistory_`/`renderFieldTs_` (IST) logic in the harness (do NOT import Code.gs — it is not an ES module). Cover: determinism/replay-safety (same `hist` → same cell string); newest-first ordering (§3.3 three-edit example); cleared-field cell (blank current line + edit time + `Previous:`); maintenance multi-line current + collapsed `Previous:` lines with per-option IST times; `Previous: (none)` for a prior all-deselected state; fallback when `hist[fk]` absent. Also state the isolated-environment trigger checklist as comments mapping to Acceptance Tests 1–9.
      Files: `supabase/google_sheets/apps-script/dryer_cell_history.test.mjs` (new)
      Verify: `node supabase/google_sheets/apps-script/dryer_cell_history.test.mjs` exits 0.

- [ ] 10. Full verification pass and isolated-environment test checklist mapped to Acceptance Tests 1–9.
      Run the frontend build and all `.mjs` harnesses; confirm the existing `dryer_row_identity.test.mjs` and `dryer_form_normalize.test.mjs` still pass (AT9 regression). Write the isolated-environment checklist (DB + Apps Script) that the frontend build cannot cover (N1): AT1 initial save (one row, `Original:` only, no `Previous:`); AT2 single-field edit (in place, one cell rewritten, one `Edited:`); AT3 multi-field edit (one `Edited:`, independent histories, untouched fields unchanged); AT4 three sequential edits (newest-first, original oldest preserved); AT5 no-op/cancel (no new `event_id`, no history); AT6 retry (no duplicate row) + replay (no duplicated `Previous:` lines) + new `event_id` on genuine edit; AT7 persistence across reload/logout; AT8 ND1 vs ND2 separate; AT9 QC/Activity/forms/headers unchanged.
      Files: none (verification + checklist in step output)
      Verify: `npm run build` succeeds; `node supabase/google_sheets/apps-script/dryer_row_identity.test.mjs`, `node supabase/google_sheets/apps-script/dryer_form_normalize.test.mjs`, `node supabase/google_sheets/apps-script/dryer_cell_history.test.mjs`, and `node src/components/dryerHistory.test.mjs` all exit 0.

---

## Isolated-environment (manual) verification — cannot be done by the build (N1)

- DB trigger behavior (item 7): apply 047 in an isolated Supabase project and
  assert `event_id` changes on a genuine edit, is identical for a no-op re-save
  and a replay, and is byte-identical to pre-047 for a pre-feature row with no
  `__hist`/`__events`.
- End-to-end Sheets rewrite (item 8): with an isolated Spreadsheet + the
  pull/ack Edge Functions, confirm an edit rewrites only changed cells in place
  (no duplicate/appended row), stacks `Previous:` lines newest-first, preserves
  the original value/time, and leaves QC and "… – Form" tabs untouched.

No push, no deploy, no production Supabase/Sheet access at any point.
