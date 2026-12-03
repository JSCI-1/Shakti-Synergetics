-- ═══════════════════════════════════════════════════════════════
-- SECURITY STEP 2 — ROLLBACK (only if something stopped working)
-- Run in: Supabase Dashboard → SQL Editor → New query → Run
--
-- Removes the step 2 rules and puts back exactly the rules that were
-- there before step 2 (saved by step2_2_APPLY.sql). Step 1 stays applied.
-- ═══════════════════════════════════════════════════════════════
BEGIN;

DO $$
DECLARE r record;
BEGIN
  -- remove every rule on the step 2 tables
  FOR r IN SELECT tablename, policyname FROM pg_policies
           WHERE schemaname = 'public' AND tablename IN ('dryer_logs','dryer_hourly_draft','quality_control_records','qc_activity_draft','qc_fg_moisture_readings','qc_fg_sieve_readings','fg_shared_draft','coa_draft','coa_issued','coa_batch_entry','process_job_cards','batch_traceability','slurry_consumption','operator_shared_draft','slurry_operator_job_cards','slurry_operator_motor_amp','thermopack_job_cards','motor_amp_status','thermopack_hourly_draft','thermopack_jobcard_draft','thermopack_motor_draft') LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', r.policyname, r.tablename);
  END LOOP;
  -- put the saved ones back
  FOR r IN SELECT * FROM public.security_backup_policies_step2 LOOP
    EXECUTE format('CREATE POLICY %I ON public.%I AS %s FOR %s TO %s %s %s',
      r.policyname, r.tablename, r.permissive, r.cmd,
      (SELECT string_agg(quote_ident(x), ', ') FROM unnest(r.roles) AS x),
      CASE WHEN r.qual       IS NOT NULL THEN 'USING (' || r.qual || ')'            ELSE '' END,
      CASE WHEN r.with_check IS NOT NULL THEN 'WITH CHECK (' || r.with_check || ')' ELSE '' END);
  END LOOP;
END $$;

DROP FUNCTION IF EXISTS public.jsci_can_view(text);
DROP FUNCTION IF EXISTS public.jsci_can_edit(text);

COMMIT;

-- Check: should show no 'jsci_' rules and the old rules back
SELECT tablename, policyname, cmd FROM pg_policies
WHERE schemaname = 'public' AND tablename IN ('dryer_logs','dryer_hourly_draft','quality_control_records','qc_activity_draft','qc_fg_moisture_readings','qc_fg_sieve_readings','fg_shared_draft','coa_draft','coa_issued','coa_batch_entry','process_job_cards','batch_traceability','slurry_consumption','operator_shared_draft','slurry_operator_job_cards','slurry_operator_motor_amp','thermopack_job_cards','motor_amp_status','thermopack_hourly_draft','thermopack_jobcard_draft','thermopack_motor_draft')
ORDER BY tablename, policyname;