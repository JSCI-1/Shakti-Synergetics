-- ════════════════════════════════════════════════════════════
-- MIGRATION 081 — Extend qc_live_draft unique index with grade
--
-- PROBLEM
--   Migration 078 added unique index with material:
--   unique (uid, tab, batch_no, date, COALESCE(material, ''))
--
--   For FG: material='', so index becomes (uid, tab, batch_no, date, '')
--   This allows only ONE row per (uid, tab, batch_no, date) for FG.
--   But FG needs multiple rows when GRADE changes (export vs normal vs colour).
--
-- SOLUTION
--   Extend the unique index to include grade for FG:
--   unique (uid, tab, batch_no, date, COALESCE(material, ''), COALESCE(grade, ''))
--
--   For RM: grade='', so COALESCE(grade, '')='' (stays same, one row per material)
--   For FG: grade='export'/'normal'/etc, so rows are unique per grade (new rows for each grade)
--   For IP: both material='' and grade='', so stays singleton per batch (same as before)
--
-- SAFETY
--   • No data loss: existing rows preserved
--   • Additive: just re-creates index with one more column
--   • Preserves RM functionality: material still deduplicates RM entries
-- ════════════════════════════════════════════════════════════

-- Drop the old index with material only
drop index if exists public.qc_live_draft_unique_with_material_idx;

-- Create new index that includes both material (for RM) and grade (for FG)
create unique index qc_live_draft_unique_idx
  on public.qc_live_draft (uid, tab, batch_no, date, COALESCE(material, ''), COALESCE(grade, ''));
