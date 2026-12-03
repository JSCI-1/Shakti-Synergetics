-- ═══════════════════════════════════════════════════════════════
-- SECURITY STEP 1 — APPLY
-- Run in: Supabase Dashboard → SQL Editor → New query → Run
-- Run ONLY after step1_1_TEST.sql shows the expected results,
-- preferably between shifts.
--
-- What it does:
--   1. Saves a copy of every "no login needed" (anon) rule, so
--      step1_3_ROLLBACK.sql can put them back exactly.
--   2. Removes those rules → nothing is readable or writable without a
--      login (employee list, OTP codes, all production / QC data, the
--      unused old tables). Logged-in users keep the access they have today.
--   3. Sheets-sync functions: only the server (service_role) can run them.
--      thermopack_associate_hourly: logged-in users only.
--
-- Not affected: logged-in operators/admins, Edge Functions (they use the
-- service role key), Google Sheets sync, WhatsApp OTP login.
-- ═══════════════════════════════════════════════════════════════
BEGIN;

-- 1. Backup of the anon rules (kept locked: RLS on, no rules)
CREATE TABLE IF NOT EXISTS public.security_backup_anon_policies_step1 AS
  SELECT tablename, policyname, permissive, cmd, qual, with_check, now() AS saved_at
  FROM pg_policies
  WHERE schemaname = 'public' AND roles = array['anon']::name[];
ALTER TABLE public.security_backup_anon_policies_step1 ENABLE ROW LEVEL SECURITY;

-- 2. Remove every anon-only rule
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tablename, policyname FROM pg_policies
           WHERE schemaname = 'public' AND roles = array['anon']::name[] LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', r.policyname, r.tablename);
  END LOOP;
END $$;

-- 3. Functions
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proname IN (
             'sheets_sync_claim_batch','sheets_sync_requeue_dryer_v2','sheets_sync_requeue_qc',
             'sheets_sync_requeue_qc_fg','sheets_sync_requeue_qc_ip','sheets_sync_requeue_qc_rm',
             'thermopack_sheets_sync_claim_batch') LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.sig);
  END LOOP;
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proname = 'thermopack_associate_hourly' LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', r.sig);
  END LOOP;
END $$;

COMMIT;

-- Check: should show 0 rows (no anon rules left)
SELECT tablename, policyname FROM pg_policies
WHERE schemaname = 'public' AND 'anon' = ANY (roles);
