-- ═══════════════════════════════════════════════════════════════
-- SECURITY STEP 1 — ROLLBACK (only if something stopped working)
-- Run in: Supabase Dashboard → SQL Editor → New query → Run
--
-- Puts back every anon rule exactly as it was (from the backup table made
-- by step1_2_APPLY.sql) and gives the functions back their old access.
-- ═══════════════════════════════════════════════════════════════
BEGIN;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM public.security_backup_anon_policies_step1 LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_policies
                   WHERE schemaname = 'public' AND tablename = r.tablename AND policyname = r.policyname) THEN
      EXECUTE format('CREATE POLICY %I ON public.%I AS %s FOR %s TO anon %s %s',
        r.policyname, r.tablename, r.permissive, r.cmd,
        CASE WHEN r.qual       IS NOT NULL THEN 'USING (' || r.qual || ')'            ELSE '' END,
        CASE WHEN r.with_check IS NOT NULL THEN 'WITH CHECK (' || r.with_check || ')' ELSE '' END);
    END IF;
  END LOOP;

  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proname IN (
             'sheets_sync_claim_batch','sheets_sync_requeue_dryer_v2','sheets_sync_requeue_qc',
             'sheets_sync_requeue_qc_fg','sheets_sync_requeue_qc_ip','sheets_sync_requeue_qc_rm',
             'thermopack_sheets_sync_claim_batch','thermopack_associate_hourly') LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO PUBLIC, anon, authenticated, service_role', r.sig);
  END LOOP;
END $$;

COMMIT;

-- Check: should list the anon rules again
SELECT tablename, policyname, cmd FROM pg_policies
WHERE schemaname = 'public' AND 'anon' = ANY (roles)
ORDER BY tablename, policyname;
