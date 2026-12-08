-- ════════════════════════════════════════════════════════════
-- MIGRATION 078 — qc_live_draft material constraint
--
-- Enable RM tab to have multiple materials per (batch_no, date).
-- Each (batch_no, date, material) combination is now a separate row.
--
-- DESIGN
--   • Old constraint: unique(uid, tab, batch_no, date)
--     → Prevented RM from having 2+ materials for same batch|date
--   • New constraint: unique(uid, tab, batch_no, date, COALESCE(material, ''))
--     → RM rows unique by material (Ligno, Sulphur Powder, etc.)
--     → IP/FG rows still unique by (uid, tab, batch_no, date)
--       (material is '', so all IP/FG rows have same COALESCE value per batch)
--
-- SAFETY
--   • No data loss: existing rows preserved
--   • No conflicts: constraint dropped then added in same transaction
--   • IP/FG unaffected: COALESCE('', '') = '' for all, same dedup as before
--   • RM enabled: each material is now independently tracked
--
-- RATIONALE for COALESCE
--   • IP/FG: material column is '', so COALESCE(material, '') = '' (all same)
--   • RM: material is 'Ligno', 'Sulphur Powder', etc., so COALESCE = actual value
--   • Result: IP/FG rows stay as (uid, tab, batch_no, date, ''),
--     but RM rows become (uid, tab, batch_no, date, 'material')
--     → RM can have multiple material entries; IP/FG still singleton per batch
-- ════════════════════════════════════════════════════════════

-- Drop old constraint
alter table public.qc_live_draft
  drop constraint qc_live_draft_uid_tab_batch_no_date_key;

-- Add new unique index with COALESCE for material deduplication
-- For RM: each material creates unique row per (uid, tab, batch_no, date)
-- For IP/FG: material is '', so COALESCE('', '') = '' (singleton per batch, same as before)
create unique index qc_live_draft_unique_with_material_idx
  on public.qc_live_draft (uid, tab, batch_no, date, COALESCE(material, ''));
