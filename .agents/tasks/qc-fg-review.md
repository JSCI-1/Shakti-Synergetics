# QC Finished Goods: ND1/ND2 dryer, moisture %, sieve label, save-before-print

The Finished Goods tab gains a Select Dryer (ND1/ND2) dropdown backed by fully independent per-dryer value buckets, the FG Moisture Content test becomes a single `%` input instead of a W/w formula, both sieve `m`-variable descriptions are relabeled, and the Print/Download button now saves one `quality_control_records` row to Supabase (anon client) before opening the print dialog — blocking the print if the save fails. The FG dropdown row is restyled so Product / Grade / Dryer align, and `013_qc_views.sql` gains additive FG columns on both views. The change is committed as `fc9c6c9` (one commit ahead of `origin/main`), which is the correct review base; the working-tree also carries unrelated uncommitted edits (DryerSection, Slurry, Thermpack, BatchTraceability) plus a related-but-separate `src/data/uplData.js` edit, none of which are part of this commit.

Watch for: (confirmed) the committed diff also restructures the UPL grade selector into a Normal/UPL Export/UPL OMRI/Colour dropdown and changes grade labels — this exceeds the plan's stated "smallest-necessary-change" FG scope but degrades gracefully and does not break; (confirmed) the `hideTests` behavior the new grade code expects lives only in the uncommitted `uplData.js`, so in the committed state WDG tests are never hidden under a UPL grade (`undefined ?? []`), which is safe but means that feature is inert until the companion file is committed.

**Verdict**: APPROVED

## High-level view

Per-dryer independence is achieved with two `valuesByDryer` buckets on `fgDraft` plus a React `key` remount (`resetKey`) of each `FormulaCalculator` on dryer switch. Non-formula inputs read/write the active bucket; formula inputs live in each calculator's local state and are cleared on remount. Legacy flat drafts migrate into the ND1 bucket via graceful fallback, so `DRAFT_VERSION` is not bumped.

Save-before-print is scoped to the FG tab only. `handlePrint` is now async: it scrapes the live DOM (the same source the printout uses) via a shared `collectReportValues()` helper, inserts exactly one row keyed by test/param/UPL ids, and prints only on success. An in-flight guard, a disabled button, and an identical-signature skip defend against duplicate rows. RM/IP keep the old direct-print path.

The sieve relabel is a `desc`-only text change on both shared formulas (keys/units/calcFn untouched), so calculations are unaffected; the label also propagates to IP wet sieve by design. FG moisture becomes a `spec-single` `%` input keeping id `fg_moisture`, so the `moisture_pct` view mapping still holds, while IP Solid Content keeps the untouched `SHARED_FORMULAS.moisture` formula.

The migration adds `fg_dryer`, `fg_shift`, `fg_batch_no`, `fg_time`, `fg_brand`, `fg_product`, `fg_grade` to both `qc_finished_goods` and `qc_all` as additive `values->>` columns; no existing column is dropped or renamed and the base table is untouched.

A known gap: shift is stored as `null` because the FG form has no shift input, and only the active dryer's values are saved per Print click — both are documented decisions.

<details>
<summary>Issues (3)</summary>

1. **UPL grade-selector scope creep** — the committed diff restructures the UPL button into a Normal/UPL Export/UPL OMRI/Colour grade dropdown and rewrites grade labels, beyond the plan's FG-only minimal scope; non-blocking (additive, degrades gracefully) but should be acknowledged as intentional, not accidental.
2. **`hideTests` depends on an uncommitted file** — the committed grade code reads `UPL_GRADES[uplGrade].hideTests`, but that property is only added in the uncommitted `src/data/uplData.js`; in the committed state it resolves to `[]`, so WDG test-hiding is inert until the companion edit is committed. Confirm `uplData.js` is committed alongside this change.
3. **Build evidence was captured on the working tree, not the isolated commit** — `npm run build` exit 0 was recorded against a tree that includes the uncommitted `uplData.js`; the committed code is a graceful-degradation subset so it still builds, but the two were not built in isolation.

</details>

<details>
<summary>Details</summary>

### Build / lint evidence

The plan's verification note records `npm run build` (vite build) at exit 0, 104 modules transformed, with the `QualityCheck-*` chunk emitted, and confirms there is no `lint` or `test` script in `package.json` (none added). Not re-run here per instructions. The build ran on the working tree, which carries the uncommitted `uplData.js`; the committed code is a strict graceful-degradation subset of it, so the committed state builds as well. (confirmed from the recorded note)

### Per-dryer ND1/ND2 independence

`fgDraft` gains `dryer: 'ND1'` and `valuesByDryer: { ND1: {}, ND2: {} }`. The derived `fgValues = (fgDraft.valuesByDryer || { ND1: fgDraft.values || {}, ND2: {} })[fgDryer]` feeds the `values` alias on the FG tab, and `setValues`'s FG branch writes `{ ...vbd, [dryer]: next }` — only the active bucket is replaced, the other is carried by reference untouched, so a switch cannot overwrite, clear, or mix the inactive dryer. (confirmed)

Formula inputs are the one place values live outside the bucket (inside each `FormulaCalculator`'s local `useState`). The dryer `onChange` calls `setResetKey(k => k + 1)`, and every calculator is keyed `${test.id}-${resetKey}`, forcing a remount that discards the previous dryer's local inputs. This is the correct mechanism for the formula cards; without it, ND1's typed sulphur/suspensibility/sieve values would visually bleed into ND2. (confirmed)

The coder recorded the exact ND1→ND2→ND1→ND2→reload sequence as a code-trace rather than an interactive run (no browser/live Supabase in the build environment). The trace is sound: bucket isolation is structural, and both buckets persist through `useDraft`, so reload restores them independently. (likely — structurally confirmed; not exercised in a live browser)

Backward compatibility: old drafts with only a flat `values` fall back to `{ ND1: fgDraft.values || {}, ND2: {} }` everywhere the buckets are read or written, so a pre-existing draft lands in ND1 without a `DRAFT_VERSION` bump. (confirmed)

### Sieve relabel and moisture %

Both `SHARED_FORMULAS.wetSieve` and `SHARED_FORMULAS.drySieve` change only the `m` variable `desc` to `Mass of Granules Retained on the Sieve (g) (% of Fines)`; `key`, `label`, `unit`, `formulaHtml`, and `calcFn: 'calcSieve'` are unchanged, so results compute identically. The shared formula means IP wet sieve shows the same new label — the plan calls this out as intended consistency. (confirmed)

FG `fg_moisture` is converted from `{ ...SHARED_FORMULAS.moisture }` to a `spec-single` with `inputType: 'number'`, `unit: '%'`, and no rule, keeping `id: 'fg_moisture'`. The `spec-single` render path emits `type="number" step="any" min="0"` bound to `values[test.id]`, so the value is a non-negative number stored in the active dryer bucket under `fg_moisture`. `SHARED_FORMULAS.moisture` is untouched and IP Solid Content (`ip_moisture_calc`) still references it, so the W/w formula survives on the IP tab. (confirmed)

### Save-before-print and duplicate protection

`handlePrint` is now async and branches on tab: RM/IP call `doPrint()` directly with no DB write (prior behavior preserved), FG runs the save path. The save captures values from `collectReportValues()`, which reads `#qc-content` (the active tab's DOM) — formula results from `[data-formula-card] .qc-calc-value[data-result]` (numeric prefix stripped of the unit), single-spec inputs from `.qc-single-spec[data-test-id]`, spec-group inputs from `[data-param-id]`, and UPL inputs from `[data-upl-id]`. The `FormulaCalculator` and `SpecTable` sources confirm these attributes exist. Because the save and the printout read the same DOM, saved == printed for the active dryer. (confirmed)

One row is inserted into `quality_control_records` with `tab: 'fg'`, `date`, `tested_by`, and a `values` jsonb merging the captured fields plus `date`, `shift: null`, `batch_no`, `time`, `brand`, `product`, `grade`, and `dryer: fgDryer`. The record encodes which dryer it holds via `values.dryer`, and only the active dryer's values are saved per click — a documented decision that keeps saved == printed. (confirmed)

Duplicate protection is layered: `if (qcSaving) return` rejects re-entry while a save is in flight, the button is `disabled={qcSaving}` and shows "Saving…", and `lastSavedSig` (JSON of `row.values`) short-circuits an identical immediate re-save straight to print without a second insert. On insert error, `qcError` is set and the function returns before `doPrint()`, so a failed save blocks printing and surfaces an inline `.qc-error`. When `supabaseReady` is false the same block fires with a clear message. (confirmed)

No service-role key appears anywhere under `src/` (checked); only the existing anon `supabase` client is used, so RLS is respected. (confirmed)

### FG dropdown row alignment

`.qc-fg-bar` now owns the padding/background/border and lays out with `align-items: flex-end` and `gap: 12px 16px`. The product dropdown reuses `.qc-dropdown-bar`, whose own padding/background/border are neutralized inside `.qc-fg-bar` and switched to a flex column so it lines up with the `.qc-grade-field` columns for Grade and Dryer. All selects in the bar share `padding: 7px 10px`, `border: 1px solid #ccc`, `border-radius: 4px`; focus/accent uses the existing `#b85c2c`/`#9e4c22`, and surfaces use `#fafaf8`/`#e0dbd4`. The `@media (max-width: 600px)` rule stacks all three fields full-width. No new palette values are introduced. (confirmed)

### Printout and migration

`printReport` gains an `fgDryer` arg and, for the FG tab only, appends `› Dryer: NDx` to the existing section/material info line; the header block and RM/IP output structure are otherwise untouched, so printed == saved visibly includes the dryer. (confirmed)

`013_qc_views.sql` adds `fg_dryer`, `fg_shift`, `fg_batch_no`, `fg_time`, `fg_brand`, `fg_product`, `fg_grade` as `values->>'...'` columns in the Finished Goods section of both `qc_finished_goods` and `qc_all`, with a comment noting moisture is now a direct `%` value. `moisture_pct` / `fg_moisture_pct` keep casting `(values->>'fg_moisture')::numeric`, valid because the storage id is unchanged. No existing column is dropped or renamed and the base table is not altered; the edits sit inside the existing `CREATE OR REPLACE VIEW` statements. (confirmed)

### Scope: UPL grade selector and the uncommitted companion file

Beyond the planned FG work, the committed `QualityCheck.jsx` replaces the UPL popup-menu button with a Grade `<select>` offering Normal / UPL Export / UPL OMRI / Colour, rewrites `gradeLabel` strings, and gates the UPL table and overall-result merge on `uplGrade === 'export' || 'omri'`. This is additive and self-consistent — `colour`/`normal` never index `UPL_GRADES`, so no undefined access occurs — but it is not described in the plan and widens the FG blast radius past the stated minimal-change intent. Flagging it as intentional-vs-accidental is the action; it does not block. (confirmed)

The new grade code reads `UPL_GRADES[uplGrade].hideTests ?? []`, but `hideTests` is added only in the uncommitted `src/data/uplData.js` (via `Object.assign([...], { hideTests: [...] })`). In the committed tree the property is absent, so the expression is `undefined ?? []` and WDG test-hiding is simply inert — safe, but the feature does not actually function until `uplData.js` is committed alongside this change. (confirmed)

</details>

<details>
<summary>File map</summary>

- `src/data/qualityData.js` — sieve `m` desc relabel on both shared formulas; FG `fg_moisture` converted to `spec-single %` (id preserved).
- `src/components/QualityCheck/QualityCheck.jsx` — per-dryer buckets + `setFgDryer`; Select Dryer dropdown + resetKey remount; `collectReportValues()` scrape helper; async save-before-print `handlePrint` with in-flight/signature guards and inline error; `printReport` shows dryer on FG; UPL grade selector restructured (beyond plan scope).
- `src/components/QualityCheck/QualityCheck.css` — `.qc-fg-bar` alignment/select styling, `.qc-error`, disabled print button, UPL split-button styles.
- `supabase/migrations/013_qc_views.sql` — additive FG columns on `qc_finished_goods` and `qc_all`; moisture mapping comment.

Not part of commit `fc9c6c9` (out of scope for this review): uncommitted working-tree edits to `src/data/uplData.js` (adds `hideTests`), `DryerSection.*`, `Slurry*.jsx`, `ThermpackJobCard.jsx`, `BatchTraceability.jsx`.

Full diff: `git diff origin/main HEAD -- src/components/QualityCheck/ src/data/qualityData.js supabase/migrations/013_qc_views.sql`

</details>
