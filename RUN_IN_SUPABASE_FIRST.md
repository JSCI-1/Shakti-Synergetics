# Run These SQL Migrations in Supabase (in order)

Go to: Supabase Dashboard → SQL Editor → New Query.
Run each file below in the order listed.

---

## Migration 084 — Fix qc_live_draft unique constraint
File: `supabase/migrations/084_fix_qc_live_draft_unique_constraint.sql`

**What it does:**
1. Drops all old partial/expression indexes on `qc_live_draft`
2. Sets `batch_no`, `date`, `material`, `grade` columns NOT NULL DEFAULT ''
3. Creates a plain column-list UNIQUE index PostgREST can use for onConflict
4. Restores the `qc_live_draft_cleanup()` function (dropped by migration 079)

**Why needed:** Fixes the 400 Bad Request errors on every qc_live_draft upsert.

---

## Migration 085 — Fix fg_shared_draft RLS policies
File: `supabase/migrations/085_fg_shared_draft_rls_open.sql`

**What it does:**
Replaces the phone-based `jsci_can_edit('quality')` RLS policies on
`fg_shared_draft` INSERT/UPDATE with simple `authenticated` policies
(same as `operator_shared_draft` and `qc_live_draft`).

**Why needed:** The old policy called `jsci_can_edit('quality')` which does a
phone-number lookup in `app_users`. When the JWT phone format doesn't exactly
match the stored format, the function returns false → Supabase returns 500 →
`saveFgSharedDraft` INSERT fails → status stays "Sharing…" forever and never
transitions to "Shared ✓".

---

## What was fixed in QualityCheck.jsx

| Issue | Root cause | Fix |
|---|---|---|
| "Sharing…" never becomes "Shared ✓" | `saveFgSharedDraft` had a complex in-flight/queue machinery where: (a) INSERT 500 was classified as `'skipped'` not `'error'`, (b) the workflow Promise ref comparison in `finally` could leave the mutex stuck held, causing all subsequent saves to return the stale Promise and never resolve. | Rewrote `saveFgSharedDraft` with a simple boolean mutex (`fgSharedSaveInFlightRef = true/null`). INSERT 500/RLS errors now return `'error'`. Unique-violation (23505) triggers a pull-and-merge then returns `'conflict'` (retried next debounce). `flushFgSharedDraft` polls the boolean mutex instead of awaiting a stale Promise. |
| fg_shared_draft 500 on INSERT | RLS `jsci_can_edit('quality')` phone lookup fails for some JWT formats | Migration 085 opens INSERT/UPDATE to any `authenticated` user |
| qc_live_draft 400 on upsert | COALESCE expression index not usable by PostgREST onConflict | Migration 084: NOT NULL columns + plain column-list index |
| "Sharing…" loop on 521 | No backoff on transient errors | Exponential backoff (2^n s, max 64s) on 5xx/network errors |
| Constant re-renders from poll | `setFgDraft` called even when merged === local | JSON.stringify comparison before applying merge |

---

## After running both migrations

```
npm run dev
```

Navigate to Quality Control → Finished Goods, fill in Date + Product + Grade + Dryer + Batch No, then type any value. Watch the bottom-left of the form:

- **"Sharing…"** appears briefly (900 ms debounce + network round-trip)  
- **"Shared ✓"** appears and stays green

In the Network tab:
- `fg_shared_draft` POST → **201** (first save) or **200** (subsequent updates)
- No 500 errors on `fg_shared_draft`
- No 400 errors on `qc_live_draft`
- `qc_live_draft_cleanup` → **204** (not 404)
