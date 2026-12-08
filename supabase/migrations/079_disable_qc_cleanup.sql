-- ════════════════════════════════════════════════════════════
-- MIGRATION 079 — Disable automatic cleanup of qc_live_draft
--
-- CHANGE: Remove automatic deletion of unsaved rows after 12 hours.
-- Rows in qc_live_draft must only be deleted when operator explicitly
-- clicks Reset button (manual cleanup via discardLiveActivity).
--
-- RATIONALE:
--   • Rows should persist so other operators can see them
--   • 12-hour auto-cleanup was deleting active work
--   • Manual Reset is the only valid trigger for deletion
-- ════════════════════════════════════════════════════════════

-- Drop the cleanup function (it's no longer needed)
drop function if exists public.qc_live_draft_cleanup();

-- Keep the rows indefinitely. Manual Reset deletes specific rows.
-- If needed later, cleanup can be done via scheduled jobs or manual queries.
