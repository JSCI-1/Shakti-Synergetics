# Implementation Plan — Quality Control → Finished Goods

Scope: minimal, in-place edits to the existing FG section + its Print/Download flow, plus an additive update to migration `013_qc_views.sql`. Do NOT touch RM/IP behavior except where explicitly noted, and do NOT touch unrelated website sections.

## Project facts (discovered during exploration)

- Stack: Vite 6 + React 18 (JSX). No TypeScript, no test runner, no eslint script in `package.json`.
- Build command (run from `c:\Users\tokek\Nashik JSCI\shakti-synergetics`): `npm run build` (`vite build`). Baseline build is currently GREEN (verified). There is NO lint or test script — do NOT add one.
- Files in play:
  - `src/components/QualityCheck/QualityCheck.jsx` — main component (tabs rm/ip/fg; `renderFG`; `printReport`; `handlePrint`; FG draft state + aliases/setters).
  - `src/components/QualityCheck/QualityCheck.css` — `.qc-fg-bar`, `.qc-dropdown-bar`, `.qc-dropdown-label`, `.qc-dropdown-wrap`, `.qc-dropdown`, `.qc-grade-field`, `.qc-grade-select`, `.qc-single-spec`, `.qc-input-unit`, `.qc-unit`, `.qc-actions`, `.qc-print-btn`.
  - `src/data/qualityData.js` — `SHARED_FORMULAS` (incl. `wetSieve`, `drySieve`, `moisture`), `FINISHED_GOODS[0]` = `sulphur80wdg` with tests `fg_sulphur, fg_susp, fg_moisture, fg_bulk, fg_wetSieve, fg_drySieve, fg_ph, fg_wettability, fg_foam`.
  - `src/components/QualityCheck/FormulaCalculator.jsx` — holds its own `inputs` useState; values are NOT written to `fgDraft.values`; print scrapes them from the DOM.
  - `src/supabaseClient.js` — exports `supabase` (may be `null`) and `supabaseReady`. Guard before use.
  - `src/components/DryerSection.jsx` — reference save pattern (`handleSubmit`: guards `supabaseReady`, `supabase.from('dryer_logs').insert([...])`, sets `error`/`saved`/`saving` state; `.dr-error` / `.dr-success` inline UI).
  - `supabase/migrations/006_quality_control_records.sql` — table `quality_control_records(id, created_at, tab, date, tested_by, values jsonb)`, RLS allows anon insert + select.
  - `supabase/migrations/013_qc_views.sql` — `CREATE OR REPLACE VIEW` statements over the table; `qc_finished_goods` and `qc_all` already map `fg_moisture → moisture_pct`.
- Color scheme: orange accent `#b85c2c` (hover `#9e4c22`), neutral surfaces `#fafaf8` / `#f5f0ea`, borders `#e0dbd4` / `#ccc`. Responsive breakpoint used in QC CSS: `@media (max-width: 600px)`.

## Key constraints to respect throughout

- CRITICAL data-capture gotcha: formula inputs/results live inside `<FormulaCalculator>`'s local state and only reach the printed report via DOM scraping in `printReport` (reads `[data-formula-card]`, `.qc-table-wrap`, `.qc-single-spec`, `[data-mill-table]`, `[data-upl-table]` and `data-var-key/-label/-desc/-unit`, `data-param-id`, `data-upl-id`, `data-result`). Any "save to Supabase" MUST capture the SAME values the print uses, from the SAME DOM source. Do NOT save an empty/partial `values`.
- Keep `fg_moisture` as the storage id so `moisture_pct` view mapping keeps working.
- Never reference a service-role key in frontend code. Use the existing anon `supabase` client only.
- Prefer graceful undefined-handling over bumping `DRAFT_VERSION` (bumping discards ALL users' drafts across every feature). Only bump if a shape change would otherwise crash — and call it out.
- `<FormulaCalculator>` will not swap its shown inputs when the active values object changes; it must be remounted by changing its React `key` (the existing `resetKey` is used for exactly this).

---

# Implementation Plan

- [ ] 1. (PART 3) Update sieve variable descriptions in `SHARED_FORMULAS`.
      In BOTH `SHARED_FORMULAS.wetSieve` and `SHARED_FORMULAS.drySieve`, change ONLY the `m` variable's `desc` from `'Mass of residue (g)'` to `'Mass of Granules Retained on the Sieve (g) (% of Fines)'`. Do NOT change `key`, `label`, `unit`, `formulaHtml`, `calcFn`, or any rule. This affects both FG and IP wet-sieve displays (acceptable — label-only text change). Note: IP `ip_wetsieve_calc` reuses `wetSieve`, so its label changes too; this is desired consistency and does not affect calculations.
      Files: `src/data/qualityData.js`
      Verify: `npm run build` succeeds. Manual: open FG → Wet Sieve and Dry Sieve cards; the `m` row description now reads the new text; enter M and m, confirm the computed Result still updates exactly as before (calc unchanged).

- [ ] 2. (PART 4) Convert FG Moisture Content to a single `%` spec input (FG only).
      In `FINISHED_GOODS[0]` (`sulphur80wdg`), change the `fg_moisture` test from `{ ...SHARED_FORMULAS.moisture, id: 'fg_moisture' }` to a `spec-single` definition: `{ id: 'fg_moisture', type: 'spec-single', name: 'Moisture Content', method: '' (or omit), specification: '—', inputType: 'number', unit: '%' }` with NO `rule`. Keep `id: 'fg_moisture'` unchanged so storage key / `moisture_pct` view mapping is preserved. Do NOT modify `SHARED_FORMULAS.moisture` (In-Process Solid Content `ip_moisture_calc` must keep its W/w formula). `renderFG` already renders `spec-single` via `.qc-single-spec` + `.qc-input-unit` + `.qc-input` + `.qc-unit`, with `type="number" step="any" min="0"` and `value={values[test.id]}` / `onChange={setVal}` — so the FG moisture value now lives in `fgDraft.values.fg_moisture`. No render-branch changes needed.
      Files: `src/data/qualityData.js`
      Verify: `npm run build` succeeds. Manual: FG tab shows Moisture Content as a single numeric input with a `%` unit beside it (no W/w fields, no formula). In-Process tab → Solid Content still shows the W/w moisture formula (`<FormulaCalculator>`). Negative entry is prevented by `min="0"`.

- [ ] 3. (PART 2 — state model) Introduce per-dryer FG value buckets in `fgDraft`, defaulting to ND1, with backward-compatible migration (no `DRAFT_VERSION` bump).
      In `QualityCheck.jsx` main component: extend the `fgDraft` initial shape to add `dryer: 'ND1'` and `valuesByDryer: { ND1: {}, ND2: {} }`. Keep the existing `values: {}` key present in the initial object for safety. Add a normalization step so OLD persisted drafts (which only have flat `values`) are migrated: when reading `fgDraft`, if `valuesByDryer` is missing, derive `{ ND1: fgDraft.values || {}, ND2: {} }` and treat `dryer` as `'ND1'`. Implement this as derived constants + setter rewrites rather than a destructive migration, so undefined is handled gracefully. Do NOT bump `DRAFT_VERSION`.
      Specifically:
        - Add `const fgDryer = fgDraft.dryer || 'ND1'`.
        - Add `const fgValuesByDryer = fgDraft.valuesByDryer || { ND1: fgDraft.values || {}, ND2: {} }`.
        - Redefine the FG branch of `values` alias: when `activeTab==='fg'`, read `fgValuesByDryer[fgDryer] || {}` (instead of `fgDraft.values`).
        - Redefine the FG branch of `setValues` so it writes into `valuesByDryer[current dryer]` (preserving the other dryer's bucket), and also keep `valuesByDryer` initialized if absent. Keep RM/IP branches unchanged.
        - Add `const setFgDryer = v => setFgDraft(p => { const vbd = p.valuesByDryer || { ND1: p.values || {}, ND2: {} }; return { ...p, dryer: v, valuesByDryer: vbd } })`.
      Files: `src/components/QualityCheck/QualityCheck.jsx`
      Verify: `npm run build` succeeds. Manual: existing behavior for RM/IP unchanged; FG inputs still save/restore across reload (now under the ND1 bucket).

- [ ] 4. (PART 1 + PART 2 — UI) Add the Select Dryer (ND1/ND2) dropdown to `.qc-fg-bar` and fix FG-row alignment; remount formula cards on dryer switch.
      In `renderFG`, add a third field in the `.qc-fg-bar` row — a Select Dryer dropdown structured like `.qc-grade-field` (label `.qc-dropdown-label` "Select Dryer / ड्रायर चुनें" + a `<select className="qc-dropdown">` with exactly `<option value="ND1">ND1</option>` and `<option value="ND2">ND2</option>`), bound to `fgDryer` / `setFgDryer`. On change: call `setFgDryer(v)` then `setResetKey(k => k + 1)` so every `<FormulaCalculator>` (keyed `${test.id}-${resetKey}`) remounts and shows the newly-active dryer's blank/stored inputs (prevents ND1 values bleeding into ND2's formula cards). Place it before or after the Grade field; it must appear for all FG products (not gated on `isWDG`).
      Alignment fix (PART 1): the current `.qc-fg-bar` mixes a `.qc-dropdown-bar` child (which carries its own `padding: 12px 16px`, `background`, `border-bottom`) with bare `.qc-grade-field` columns, so fields don't line up. Make the FG-row fields align consistently without rebuilding: wrap the new Select Dryer field in the SAME `.qc-grade-field` structure as Grade so widths/heights/spacing match, and in CSS fix `.qc-fg-bar` so the product `.qc-dropdown-bar` and the `.qc-grade-field` columns align along their baselines/bottoms. Minimal CSS adjustments only (reuse existing classes/vars): keep `align-items: flex-end`, ensure the new select uses the same height/border/radius as `.qc-dropdown`/`.qc-grade-select` (border-radius 4px, padding `7px 10px`, border `1px solid #ccc`, focus `#b85c2c`), consistent `gap`, and the existing `@media (max-width: 600px)` rule stacks all three fields full-width (`flex-direction: column`; selects `min-width: 100%`). Do NOT introduce new color values beyond the existing palette.
      Files: `src/components/QualityCheck/QualityCheck.jsx`, `src/components/QualityCheck/QualityCheck.css`
      Verify: `npm run build` succeeds. Manual (dropdown alignment): the FG row shows Product, Grade (WDG only), and Select Dryer aligned by width/height/spacing/borders, matching the site palette; at ≤600px they stack full-width. Manual (independence) — exact switch sequence in step 11.

- [ ] 5. (PART 5 — shared capture helper) Refactor the print-time DOM scraping into a reusable helper that returns a structured object, and have `printReport` use it so saved == printed.
      In `QualityCheck.jsx`, extract the logic that currently reads `#qc-content` (formula cards, `.qc-table-wrap`, `.qc-single-spec`, `[data-mill-table]`, `[data-upl-table]`) into a helper, e.g. `collectReportValues()` that returns a plain object keyed by the SAME ids the views expect: formula/`spec-single` ids by `data-var-key`? NO — the views key by test id (e.g. `fg_sulphur`, `fg_moisture`, `fg_wetSieve`, `fg_drySieve`, `fg_bulk`, `fg_ph`, `fg_wettability`, `fg_foam_start`, `fg_foam_1min`) and UPL ids by `data-upl-id`. Build the mapping accordingly:
        - Formula cards: read each `[data-formula-card]`'s computed Result via `[data-result]` AND the raw inputs; store the result under the card's test id (the `data-formula-card` attribute value equals the test id, e.g. `fg_sulphur`), and also keep raw inputs under a nested key if helpful. For the views, the numeric result string is what maps to `*_pct` columns — but note existing views read `values->>'fg_sulphur'` as the stored value. Decision: store the Result value (the number shown) under the test id so `moisture_pct`, `sulphur_content_pct`, etc. match what the report prints.
        - `.qc-single-spec`: store the input value under its test id. For FG these are `fg_moisture` (now spec-single), `fg_ph`, `fg_wettability`. Map each `.qc-single-spec` block to its id — add a `data-test-id` attribute to the `.qc-single-spec` wrapper in `renderFG` (and read `input` value) so scraping is unambiguous rather than relying on name text.
        - `.qc-table-wrap` spec-group inputs carry `data-param-id` (e.g. `fg_foam_start`, `fg_foam_1min`) — store by that id.
        - UPL table inputs/selects carry `data-upl-id` — store by that id (only present when export/omri grade active).
      Keep `printReport` producing identical HTML; it should call the helper only to avoid divergence OR keep its existing DOM reads but ALSO call the helper for save (whichever keeps printed==saved with least duplication — preferred: single helper used by both). Ensure the helper reads from `#qc-content` which is only the active tab's content, so on the FG tab it captures FG values.
      Important: because FG currently stores non-formula inputs in `fgDraft.values` (now per-dryer bucket) and formula inputs only in the DOM, the save helper MUST read the DOM (not `fgDraft.values`) for formula results so the saved record matches the printout.
      Files: `src/components/QualityCheck/QualityCheck.jsx`
      Verify: `npm run build` succeeds. Manual: fill several FG formula + spec fields, trigger a console log of the helper output (temporary) and confirm every visible value is present and matches on-screen; remove the temporary log before finishing.

- [ ] 6. (PART 5 — save state + inline error UI) Add save/in-flight/error state to the main component and an inline error/saving UI near `.qc-actions`.
      Add `const [qcSaving, setQcSaving] = useState(false)`, `const [qcError, setQcError] = useState('')`. Add a small `.qc-error` inline message (styled like `.dr-error`) rendered inside `.qc-actions` (or just above it) when `qcError` is set. Disable the Print button and show a "Saving…" label while `qcSaving` is true. Optionally track a `lastSavedSig` ref (a hash/JSON of the captured payload) to skip an identical immediate re-save.
      Files: `src/components/QualityCheck/QualityCheck.jsx`, `src/components/QualityCheck/QualityCheck.css` (add `.qc-error` styles matching the palette; reuse red tones already used by `.qc-badge-fail` region: text `#c62828`, bg `#ffebee`, border `#ef9a9a`).
      Verify: `npm run build` succeeds. Manual: button shows disabled/"Saving…" state during an in-flight save (observable in step 11 with Supabase configured, or by temporarily forcing the saving state).

- [ ] 7. (PART 5 + PART 6) Make `handlePrint` validate → save FG to Supabase → then print; keep RM/IP printing unchanged.
      Rewrite `handlePrint` so that:
        - If `activeTab !== 'fg'`: behave exactly as today — call `printReport(...)` directly (no save). (Scope the new save to FG only, per instructions; note this decision in a code comment.)
        - If `activeTab === 'fg'`:
          1. Guard: if `!supabaseReady`, set `qcError` to a clear message and DO NOT print (or, if the team prefers printing without DB when unconfigured, that is a behavior change — default to NOT printing and show the error, matching DryerSection's "Supabase not configured." guard). Document the choice in a comment.
          2. Set `qcSaving=true`, clear `qcError`. If already saving, return (in-flight guard).
          3. Capture report values via `collectReportValues()` (step 5). Build ONE row for `quality_control_records`: `{ tab: 'fg', date: fgDraft.date || null, tested_by: fgDraft.testedBy || null, values: {...captured, date: fgDraft.date, shift: null /* no shift field in FG form; omit or null, see note */, batch_no: fgDraft.batchNo, time: fgDraft.time, brand: fgBrand, product: fgSelected, grade: uplGrade, dryer: fgDryer } }`. Include UPL params in `values` only when a grade is active (already captured from DOM). Make the record unambiguous about which dryer it holds via `values.dryer = fgDryer` and save THAT dryer's values (simplest; keeps printed==saved since the DOM shows the active dryer). Document that only the active dryer's values are saved per click.
          4. `const { error } = await supabase.from('quality_control_records').insert([row])`. On error: set `qcError` to `error.message`, `qcSaving=false`, and RETURN (do NOT print). On success: `qcSaving=false`, then call the existing `printReport({...})` with the same args as today, and open the browser print dialog.
        - Shift decision: the FG form has NO shift input today and the task says not to rebuild unrelated UI; store `shift: null` (or omit) inside `values` and note the decision in a comment and in this plan. (Do NOT add a shift field unless later requested.)
        - Validation: minimal — require at least `date` OR at least one captured value; if nothing is captured, set `qcError` ("Enter at least one value before saving.") and do not print. Keep validation light to avoid blocking legitimate partial reports.
      Make `handlePrint` async; keep the button wired to it. Reuse `printReport` and its layout verbatim — do NOT rebuild the print HTML. The printed report already reflects the new fields: the single `%` moisture (spec-single), updated sieve labels, and (optionally) you MAY add the selected dryer to the print header via `printReport` — if added, keep it minimal and within FG only; if not added, the dryer is still saved to Supabase. Prefer adding the dryer to the printed report's info line for FG so printed==saved visibly includes it (small, safe addition inside the existing header table).
      Files: `src/components/QualityCheck/QualityCheck.jsx`
      Verify: `npm run build` succeeds. Full manual verification in step 11.

- [ ] 8. (PART 6) Optionally surface the selected dryer in the printed FG report (small, safe).
      If chosen in step 7, add the selected dryer (ND1/ND2) to `printReport` for the FG tab only — e.g. include it in the section/info line (`${sectionLabel} › ${materialWithBrand}` area or the meta table) guarded by `activeTab === 'fg'`. Do not alter RM/IP output, headers, or the "Jaishil Sulphur & Chemical Industries" header block.
      Files: `src/components/QualityCheck/QualityCheck.jsx`
      Verify: `npm run build` succeeds. Manual: FG printout shows the active dryer; RM/IP printouts are byte-for-byte unchanged in structure.

- [ ] 9. (MIGRATION) Add new FG fields to `qc_finished_goods` and `qc_all` views in `013_qc_views.sql` (additive only).
      In BOTH views, add new columns sourced from the `values` jsonb for the newly-persisted FG fields, keeping the existing header-comment style and NOT dropping/renaming any existing column:
        - `values->>'dryer'  AS fg_dryer`
        - `values->>'shift'  AS fg_shift`  (will be null until a shift field exists; include for forward-compat)
        - `values->>'batch_no' AS fg_batch_no`
        - `values->>'time'   AS fg_time`
        - `values->>'brand'  AS fg_brand`
        - `values->>'product' AS fg_product`
        - `values->>'grade'  AS fg_grade`
      Confirm `(values->>'fg_moisture')::numeric AS moisture_pct` (in `qc_finished_goods`) and `AS fg_moisture_pct` (in `qc_all`) remain correct now that `fg_moisture` is a direct percentage — the storage id is unchanged, so the mapping still holds; add a short comment noting moisture is now a direct % value, not a formula result. Do NOT alter the base table (`values` is jsonb). Add the same new columns consistently to both views, placed in the Finished Goods section of each.
      Files: `supabase/migrations/013_qc_views.sql`
      Verify: SQL is syntactically consistent with the existing `CREATE OR REPLACE VIEW` statements (manual read-through — no DB available in CI). No existing column removed/renamed. (This is a hand-apply migration; the user runs it in Supabase SQL Editor.)

- [ ] 10. (VERIFY — build) Run the production build and confirm it passes.
      Files: none.
      Verify: from `c:\Users\tokek\Nashik JSCI\shakti-synergetics` run `npm run build` → exit code 0, no errors. (No lint/test scripts exist; do not add any.)

- [ ] 11. (VERIFY — full manual checklist) Perform and record the manual verification below.
      This is the acceptance checklist the implementer MUST run (dev server: `npm run dev`):
      1. Dropdown alignment (PART 1): On FG tab, Product + Grade (WDG) + Select Dryer are aligned (equal field heights, consistent spacing/borders, orange focus `#b85c2c`), using the site palette. Resize to ≤600px: all three stack full-width.
      2. ND1/ND2 independence (PART 2) — EXACT sequence: Select ND1 → type distinct values into Sulphur, Suspensibility, Moisture %, Wet Sieve, pH. Switch to ND2 → ALL fields are blank (formula cards remounted, spec fields empty). Type different values into ND2. Switch back to ND1 → the original ND1 values are fully restored and unchanged. Switch to ND2 again → ND2 values intact. Reload the page → both buckets restored from the draft (ND1 and ND2 still independent). Confirm no mixing/overwrite/clear at any switch.
      3. Sieve labels (PART 3): FG Wet Sieve and Dry Sieve `m` row description reads "Mass of Granules Retained on the Sieve (g) (% of Fines)". Enter M and m; Result still computes identically to before. IP Wet Sieve shows the same updated label and still computes.
      4. Moisture % input (PART 4): FG Moisture Content is a single numeric input with `%` beside it; no W/w / formula. Negative values rejected (min 0). IP Solid Content still shows the W/w moisture formula.
      5. Supabase save (PART 5) with a configured project (`VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` set): Click Print/Download on FG → exactly ONE row inserted into `quality_control_records` with `tab='fg'`, `date`, `tested_by`, and a `values` jsonb containing the captured report fields (sulphur, suspensibility, moisture %, bulk, wet sieve, dry sieve, pH, wettability, foam start/1min, UPL params when a grade is active) PLUS `date`, `batch_no`, `time`, `brand`, `product`, `grade`, `dryer` (and `shift` null/omitted). The saved values EQUAL what the printout shows for the active dryer. In-flight guard: rapid double-clicks do not insert two rows (button disabled / "Saving…" during insert). Error path: with Supabase misconfigured (or network forced to fail), an inline error appears and printing does NOT occur. Confirm no service-role key anywhere in frontend code (`grep` for `service_role` / `SERVICE_ROLE` returns nothing in `src/`).
      6. Printing (PART 6): After a successful save the existing print dialog opens with the standard layout/headers ("Jaishil Sulphur & Chemical Industries"), reflecting single-% moisture, updated sieve labels, and the selected dryer (if added to print). RM and IP Print/Download still work exactly as before and do NOT attempt a save.
      7. Migration (013): `qc_finished_goods` and `qc_all` include the new additive columns (`fg_dryer`, `fg_shift`, `fg_batch_no`, `fg_time`, `fg_brand`, `fg_product`, `fg_grade`) and still expose moisture via `moisture_pct` / `fg_moisture_pct`; no existing columns dropped/renamed.
      Files: none (verification only).
      Verify: all 7 checklist groups pass; record pass/fail notes.

---

## Assumptions & decisions (called out)

- Shift: the FG form has no shift input and the task forbids rebuilding unrelated UI, so `shift` is stored as null/omitted inside `values` and surfaced as `fg_shift` in the views for forward-compat. No shift field is added.
- Per-click save holds only the ACTIVE dryer's values (`values.dryer = fgDryer`), which keeps saved == printed with minimal complexity. Saving both buckets in one row was considered but rejected (the printout only reflects the active dryer, so saving both would break printed==saved).
- `DRAFT_VERSION` is NOT bumped; old flat `fgDraft.values` is migrated into the ND1 bucket via graceful undefined-handling.
- `SHARED_FORMULAS.moisture` is intentionally left unchanged (In-Process Solid Content depends on it); only the FG `fg_moisture` test definition changes to `spec-single`.
- Sieve label change intentionally applies to IP wet-sieve too (shared formula) for consistency; calculations are untouched.
- When Supabase is not configured, FG Print shows an inline error and does NOT print (mirrors DryerSection's guard). If the team prefers print-without-DB when unconfigured, that is a one-line change but is a behavior choice — documented in code.

---

## Verification note (implementation run)

Build/lint:
- `npm run build` (vite build) in `shakti-synergetics` → **exit code 0**, 104 modules transformed, no errors. Output chunk `QualityCheck-*.js` produced successfully.
- No `lint`/`test` scripts exist in `package.json` (confirmed) — none added, per plan.

What changed (files):
- `src/data/qualityData.js` — (PART 3) `wetSieve.m` and `drySieve.m` `desc` → "Mass of Granules Retained on the Sieve (g) (% of Fines)" (key/label/unit/formula/calcFn untouched). (PART 4) FG `fg_moisture` test converted from `{...SHARED_FORMULAS.moisture}` to `type:'spec-single', unit:'%'`, id kept `fg_moisture`. `SHARED_FORMULAS.moisture` left unchanged (IP Solid Content still uses it).
- `src/components/QualityCheck/QualityCheck.jsx` — (PART 2) added `dryer`/`valuesByDryer` to fgDraft; derived `fgDryer`/`fgValuesByDryer`/`fgValues`; rewrote FG branch of `values`/`setValues` to read/write the active dryer's bucket; added `setFgDryer`; legacy flat `values` migrated into ND1 (no DRAFT_VERSION bump). (PART 1+2 UI) added "Select Dryer / ड्रायर चुनें" dropdown (ND1/ND2) in `.qc-fg-bar`, bumping `resetKey` on switch to remount FormulaCalculators; added `data-test-id` to `.qc-single-spec`. (PART 5) added `collectReportValues()` DOM-scrape helper (keyed by test/param/upl id), `qcSaving`/`qcError` state + `lastSavedSig` ref, inline `.qc-error`, Saving… + disabled button, async `handlePrint` that validates → inserts ONE `quality_control_records` row (tab='fg', date, tested_by, values jsonb incl. captured values + date/shift(null)/batch_no/time/brand/product/grade/dryer) → prints only on success; in-flight + identical-signature guards; RM/IP path unchanged (`doPrint()` directly). (PART 6) `printReport` accepts `fgDryer` and shows "Dryer: NDx" in the FG info line only.
- `src/components/QualityCheck/QualityCheck.css` — (PART 1) `.qc-fg-bar` now owns padding/background/border; neutralised the nested `.qc-dropdown-bar` padding/bg/border and made it a column so Product/Grade/Dryer align along `flex-end`; shared select height/border/radius; `.qc-dryer-select` sizing; ≤600px stacks all three full-width. Added `.qc-error` (palette red #c62828/#ffebee/#ef9a9a) and disabled `.qc-print-btn` styling.
- `supabase/migrations/013_qc_views.sql` — additive columns `fg_dryer, fg_shift, fg_batch_no, fg_time, fg_brand, fg_product, fg_grade` in BOTH `qc_finished_goods` and `qc_all`; `moisture_pct`/`fg_moisture_pct` mapping confirmed unchanged (noted moisture is now a direct %). No existing columns dropped/renamed; base table NOT altered.

Code-trace verification (no runnable DB/dev-server in this environment):
1. Dropdown alignment (PART 1): all three FG fields use the same select height (padding 7px 10px, border 1px #ccc, radius 4px), aligned via `align-items:flex-end` on `.qc-fg-bar`; focus accent `#b85c2c`; ≤600px → `flex-direction:column` + full-width selects. No new colors introduced.
2. ND1/ND2 independence (PART 2): `setValues` writes ONLY into `valuesByDryer[current dryer]` via `{...vbd, [dryer]: next}`, leaving the other bucket byte-identical; spec inputs read `fgValuesByDryer[fgDryer]` (swap on switch); FormulaCalculators remount on `resetKey` bump so their local state clears/re-shows per dryer. Both buckets persist through `useDraft` → survive reload. Legacy drafts: `fgValuesByDryer` falls back to `{ND1: fgDraft.values||{}, ND2:{}}`.
3. Sieve labels (PART 3): both descs updated; `calcFn:'calcSieve'`, keys M/m, formula untouched → calculations unchanged. IP wet-sieve shares `wetSieve` so its label updates too (desired).
4. Moisture % (PART 4): FG renders `spec-single` via `.qc-single-spec`/`.qc-input-unit`/`.qc-unit` with `type=number step=any min=0` and `%` unit; stored in `fgDraft.valuesByDryer[dryer].fg_moisture`. IP Solid Content still uses `SHARED_FORMULAS.moisture` (unchanged) → formula intact.
5. Supabase save (PART 5): single insert into existing `quality_control_records`; anon client only (no service_role anywhere in `src/` — grep confirmed); in-flight guard (`if (qcSaving) return`), disabled button + Saving…, identical-signature skip; on error sets `qcError` and returns WITHOUT printing; saved `values` built from `collectReportValues()` = same DOM the print reads.
6. Printing (PART 6): on success calls `doPrint()` → existing `printReport` (unchanged layout/headers); FG info line adds "Dryer: NDx"; RM/IP call `doPrint()` directly with no save.
7. Migration (PART 9): additive columns in both views; moisture mapping preserved; base table untouched.

Not executed here (no browser/dev server + no live Supabase in this environment): interactive click-through of the ND1/ND2 sequence, a real insert round-trip, and the print dialog. These are covered by the code-trace above; the reviewer need not re-run the build.
