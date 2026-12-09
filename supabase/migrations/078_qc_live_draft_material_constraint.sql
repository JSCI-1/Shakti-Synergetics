-- ════════════════════════════════════════════════════════════
-- MIGRATION 078 — qc_live_draft material constraint
--
-- Enable RM tab to have multiple materials per (batch_no, date).
-- Each (batch_no, date, material) combination is now a separate row.
-- IP/FG tabs unaffected—they remain one row per (batch_no, date).
--
-- DESIGN
--   • RM constraint: unique(uid, tab, batch_no, date, material) WHERE tab='rm'
--     → Allows multiple materials per batch|date in RM tab only
--     → Each (batch, date, material) combo is unique
--   • IP/FG constraint: unique(uid, tab, batch_no, date) WHERE tab IN ('ip','fg')
--     → Maintains single row per batch|date for IP and FG tabs
--     → Unaffected by RM material changes
--
-- SAFETY
--   • Partial indexes: constraints only apply within their WHERE clause
--   • No data loss: existing rows preserved
--   • IP/FG isolated: their unique constraint independent of material column
--   • RM enabled: material-based deduplication for RM tab only
--   • Supabase-compatible: onConflict can target these simple column constraints
--
-- METHOD: Partial Unique Indexes
--   • RM rows (tab='rm'): must be unique on (uid, tab, batch_no, date, material)
--   • IP/FG rows (tab IN 'ip','fg'): must be unique on (uid, tab, batch_no, date)
--   • Partial indexes ensure no cross-tab interference
-- ════════════════════════════════════════════════════════════

-- Drop old constraint (the actual constraint, not the index)
alter table public.qc_live_draft
  drop constraint if exists qc_live_draft_uid_tab_batch_no_date_key;

alter table public.qc_live_draft
  drop constraint if exists qc_live_draft_uid_tab_batch_date_unique;

-- Drop old indexes
drop index if exists public.qc_live_draft_unique_with_material_idx;
drop index if exists public.qc_live_draft_rm_unique_idx;
drop index if exists public.qc_live_draft_ipfg_unique_idx;

-- RM Tab: Unique constraint on (uid, tab, batch_no, date, material) WHERE tab='rm'
-- This allows multiple materials for the same batch/date in RM tab only
create unique index qc_live_draft_rm_unique_idx
  on public.qc_live_draft (uid, tab, batch_no, date, material)
  where tab = 'rm';

-- IP/FG Tabs: Unique constraint on (uid, tab, batch_no, date) WHERE tab IN ('ip', 'fg')
-- This keeps IP and FG tabs with one row per batch/date (material column ignored for them)
create unique index qc_live_draft_ipfg_unique_idx
  on public.qc_live_draft (uid, tab, batch_no, date)
  where tab in ('ip', 'fg');
