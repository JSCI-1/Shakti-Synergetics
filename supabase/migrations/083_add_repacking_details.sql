-- ════════════════════════════════════════════════════════════
-- MIGRATION 083 — Add Repacking Details to Dryer Logs
-- ════════════════════════════════════════════════════════════
-- Purpose: Add repacking_details JSONB column to dryer_logs table
-- Impact: Non-destructive. Existing data untouched. New column defaults to NULL.
-- Rollback: DROP COLUMN repacking_details;

-- Add repacking_details column
-- Structure: array of objects
-- [{
--   old_material: string,
--   old_bags: string,
--   old_qty: string,
--   old_total: string,
--   old_total_manual: boolean,
--   new_material: string,
--   new_bags: string,
--   new_qty: string,
--   new_total: string,
--   new_total_manual: boolean
-- }, ...]

alter table dryer_logs 
add column if not exists repacking_details jsonb;

-- Comment for documentation
comment on column dryer_logs.repacking_details is 
'Array of repacking entries per dryer log day. Each entry contains old and new bag details with auto-calculated totals.';
