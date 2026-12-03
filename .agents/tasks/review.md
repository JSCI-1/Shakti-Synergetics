# Daily Production Tracking and QualityCheck FG Balance

This change adds a `daily_production` Supabase table so the Dryer Operator's
submitted totals are persisted and immediately visible to the Quality Control team.
The Dryer section threads the logged-in user's name down to the form and upserts
a record per date on every log-sheet save. The Quality Control Finished Goods tab
gains a `ProductionBalance` component that reads those records and lets QC enter
the FG used, showing today's remaining balance inline and in the print report.
The In-Process section also picks up three fixes: the Additional Test selector reverts
to a plain `<select>`, `V9` is restored to the mill list, and the `ipBT.reset()` call
is removed from the IP reset handler.

Watch for: **confirmed** — The SQL schema the migration creates diverges significantly from the
plan spec. The plan called for `(date, shift, dryer_type)` as the unique key so one row
per dryer per shift per day could be tracked independently; the implementation collapses
this to `production_date UNIQUE`, meaning one row per calendar day shared across
both dryers and both shifts. The `DryerSection` upsert writes to `production_date`
with `total_kg`, which matches the implemented schema, but it silently replaces
whatever the other dryer/shift wrote earlier in the day rather than accumulating.
The `saveFgUsed` in QC also unconditionally sets `total_kg` back to
`prodBalance?.todayTotal ?? 0` when saving `fg_used_kg`, risking a write of `0`
for `total_kg` if the FG tab is opened before the dryer operator has submitted.

**Verdict**: NEEDS_CHANGES

---

## High-level view

The SQL migration introduces a `daily_production` table keyed on `production_date DATE UNIQUE` — one row per calendar day. This is a deliberate departure from the plan's per-shift, per-dryer-type schema. As a result, the last `DryerSection.handleSubmit` call of the day wins: if Dryer 1 saves 800 kg and Dryer 2 later saves 500 kg, the row ends up showing 500 kg. This is a data-loss pattern.

The `remaining_kg` column is a generated column (`total_kg - fg_used_kg`), which is a clean approach — QC reads it directly without computing it client-side. However, the `saveFgUsed` function in `QualityCheck.jsx` upserts `{ total_kg: prodBalance?.todayTotal ?? 0 }` along with the updated `fg_used_kg`. On a cold start where the FG tab loads before any production is logged, `todayTotal` is `null`, the fallback is `0`, and the upsert writes `total_kg = 0` — zeroing out a value the Dryer Operator already saved.

The In-Process section changes are confirmed: Additional Test is a plain `<select>`, `IP_MILLS` contains all 10 mills including V9, and `ipBT.reset()` is absent from the IP reset branch.

The `DryerSection` → `App` → `DryerForm` prop chain is wired correctly: `App` passes `user={user}` to `DryerSection`, `DryerSection` accepts `{ user }` and passes `userName={user?.name ?? ''}` to both `DryerForm` instances, and `DryerForm` uses `userName` as `entered_by` in the upsert.

The `qc_select` policy includes `sections @> '["Dryer Operator"]'`, so dryer operators can read — but the policy name implies QC-only ownership, which will confuse future maintainers. No current UI path requires the dryer operator to read back after insert, so this is a clarity issue rather than a functional gap.

---

<details>
<summary>Issues (4)</summary>

1. **Dryer upsert overwrites across dryers/shifts** — The `production_date UNIQUE` constraint means the second dryer to submit in a day silently replaces the first's `total_kg`. If both dryers operate simultaneously or on different shifts, one record is lost. Either accumulate with `total_kg = daily_production.total_kg + EXCLUDED.total_kg` in the SQL upsert, or restore the per-shift/per-dryer-type unique key from the plan.

2. **`saveFgUsed` can zero `total_kg`** — `saveFgUsed` upserts `{ total_kg: prodBalance?.todayTotal ?? 0 }`. If the FG tab is opened before any production row exists, `todayTotal` is `null`, the fallback writes `total_kg = 0`, and the generated `remaining_kg` goes negative. The fix is to only write `fg_used_kg` in the QC upsert and leave `total_kg` to the dryer side — use a SQL-level partial update or ensure the upsert only sets `fg_used_kg` on conflict without touching `total_kg`.

3. **No Dryer Operator SELECT policy** — The migration has `qc_select` that includes `sections @> '["Dryer Operator"]'`, so dryer operators can read. But the policy is named `qc_select` and is scoped under a "Quality Control" comment header, making the intent ambiguous. More importantly, if the intent is for QC to see *only* QC and Dryer Operator rows and not admin rows, the `admin_all` policy already covers admins. The missing concern: there is no explicit SELECT granted to admins separately — they get it through `admin_all` `FOR ALL`, which is fine. This is a naming/clarity issue rather than a security gap, but worth a comment in the migration.

4. **`fetchProdBalance` fires on tab switch but not on date change** — The `useEffect` dependency array is `[activeTab]` only. If the user changes the `date` field while on the FG tab, the balance shown does not refresh. The plan's spec called for fetching the latest two rows without filtering by date, and the implementation does use `.limit(2)` without a date filter, so the production balance always shows the most recent rows regardless of the displayed date — but this could be surprising when `date` is set to a past date for a historical report.

</details>

---

<details>
<summary>Details</summary>

### Schema divergence: one-row-per-day vs per-shift/per-dryer-type

The plan specified:

```
unique (date, shift, dryer_type)
```

The migration implements:

```sql
production_date date UNIQUE NOT NULL
```

This makes every calendar day a single record shared by both dryers and both shifts. The `DryerSection` upsert uses `{ onConflict: 'production_date' }` and writes `total_kg: totalKg` — a full overwrite, not an increment. If the New Dryer shift logs 600 kg and then the Old Dryer logs 400 kg, the row ends at 400 kg.

The implementation chose this schema because `QualityCheck.fetchProdBalance` queries without a shift/dryer filter (`.limit(2)` on all rows ordered by date) and the `ProductionBalance` UI presents a single daily total. That design requires the single-row-per-day schema to be coherent. Changing back to the plan's per-row schema would require summing across rows in `fetchProdBalance`. Either approach works, but the current one loses data silently.

### `saveFgUsed` clobbers `total_kg`

```js
await supabase.from('daily_production').upsert(
  { production_date: today, total_kg: prodBalance?.todayTotal ?? 0, fg_used_kg: parseFloat(fgUsedEdit) || 5 },
  { onConflict: 'production_date' }
)
```

On a fresh day when QC opens the FG tab before the dryer operator submits: `prodBalance` is `null`, `todayTotal` is `null`, fallback is `0`. The upsert inserts a new row with `total_kg = 0`. If the dryer operator submits later and their upsert also writes `total_kg`, it overwrites QC's row with the correct value — but only if the dryer submits after QC. If QC saves FG used again after the dryer has already posted production, QC's upsert will include the correct `todayTotal` from the last `fetchProdBalance` call, so the race window is: QC opens FG tab → production row does not exist → QC saves FG used → row created with `total_kg = 0` → dryer submits and overwrites. The dryer's upsert wins in this scenario, so in practice the risk exists only if QC saves FG used on a day with no production yet.

The clean fix: the `saveFgUsed` upsert should not include `total_kg` at all. Supabase's `upsert` with `onConflict` allows writing only the conflict key plus the changed columns; the generated `remaining_kg` will recalculate from whatever `total_kg` already exists in the row.


</details>

---

<details>
<summary>File map</summary>

| File | What changed |
|------|-------------|
| `supabase/migrations/008_daily_production.sql` | New migration: `daily_production` table with `production_date DATE UNIQUE`, `total_kg`, `fg_used_kg`, generated `remaining_kg`, and four RLS policies |
| `src/components/DryerSection.jsx` | `DryerForm` gains `userName` prop; `handleSubmit` upserts to `daily_production` after successful insert; `DryerSection` accepts `{ user }` and threads `user?.name` to both forms |
| `src/App.jsx` | `<DryerSection user={user} />` — adds the `user` prop pass-through |
| `src/components/QualityCheck/QualityCheck.jsx` | Supabase imports added; `prodBalance`, `prodBalanceLoading`, `fgUsedEdit`, `fgSaving` state added; `fetchProdBalance` and `saveFgUsed` functions added; `ProductionBalance` sub-component added before export; `renderFG()` renders `<ProductionBalance>` at top; FG `handleReset` calls `fetchProdBalance()`; `printReport` gains `prodBalance` param and Production Balance HTML block; IP Additional Test changed to plain `<select>`; `ipBT.reset()` removed from IP reset; `V9` added to `IP_MILLS` |
| `src/components/QualityCheck/QualityCheck.css` | `qc-prod-bal-*` block appended for Production Balance styles |

Full diff: `git diff main` from project root.
</details>
