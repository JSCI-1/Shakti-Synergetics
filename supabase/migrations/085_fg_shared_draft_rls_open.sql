-- ════════════════════════════════════════════════════════════
-- MIGRATION 085 — Relax fg_shared_draft RLS for all QC operators
--
-- PROBLEM
--   The INSERT/UPDATE policies call jsci_can_edit('quality') which does a
--   phone-based lookup in app_users.  On some accounts the JWT phone format
--   doesn't match the stored format → the function returns false → 500.
--   Result: saveFgSharedDraft INSERT always fails → "Sharing…" forever.
--
-- FIX
--   Replace the policies with simple "any authenticated user can write"
--   policies, matching the approach used by operator_shared_draft (migration
--   058) and qc_live_draft (migration 076).  The SELECT policy already
--   allows all authenticated users to read.
--
--   Phone-based access control is kept at the application layer (the login
--   page and navigation guards); the DB table is not the right place for it
--   because JWT phone normalisation is unreliable across different auth flows.
--
-- SAFETY
--   • Re-runnable: DROP IF EXISTS before CREATE.
--   • No data is modified.
--   • SELECT policy is unchanged (already open to authenticated).
-- ════════════════════════════════════════════════════════════

-- Drop every INSERT / UPDATE policy that might exist under any name.
DROP POLICY IF EXISTS "qc_insert_fg_shared_draft"      ON public.fg_shared_draft;
DROP POLICY IF EXISTS "qc_update_fg_shared_draft"      ON public.fg_shared_draft;
DROP POLICY IF EXISTS jsci_fg_shared_draft_insert       ON public.fg_shared_draft;
DROP POLICY IF EXISTS jsci_fg_shared_draft_update       ON public.fg_shared_draft;

-- New open INSERT policy: any authenticated user may insert.
CREATE POLICY fg_shared_draft_insert
  ON public.fg_shared_draft
  FOR INSERT
  TO authenticated
  WITH CHECK (true);

-- New open UPDATE policy: any authenticated user may update.
CREATE POLICY fg_shared_draft_update
  ON public.fg_shared_draft
  FOR UPDATE
  TO authenticated
  USING (true)
  WITH CHECK (true);

-- Ensure SELECT policy exists (idempotent — won't break if already present).
DROP POLICY IF EXISTS "qc_select_fg_shared_draft" ON public.fg_shared_draft;
CREATE POLICY fg_shared_draft_select
  ON public.fg_shared_draft
  FOR SELECT
  TO authenticated
  USING (true);

-- Grant table-level permissions so the policies above can take effect.
GRANT SELECT, INSERT, UPDATE ON public.fg_shared_draft TO authenticated;
