-- ═══════════════════════════════════════════════════════════════
-- SECURITY STEP 2 — APPLY  (per-role access, admins view-only)
-- Run in: Supabase Dashboard → SQL Editor → New query → Run
-- Run ONLY after step2_1_TEST.sql shows the expected results.
-- Undo with step2_3_ROLLBACK.sql.
-- ═══════════════════════════════════════════════════════════════
-- Tables covered (21): dryer_logs, dryer_hourly_draft, quality_control_records, qc_activity_draft, qc_fg_moisture_readings, qc_fg_sieve_readings, fg_shared_draft, coa_draft, coa_issued, coa_batch_entry, process_job_cards, batch_traceability, slurry_consumption, operator_shared_draft, slurry_operator_job_cards, slurry_operator_motor_amp, thermopack_job_cards, motor_amp_status, thermopack_hourly_draft, thermopack_jobcard_draft, thermopack_motor_draft
--
-- Rules (logged-in users only — step 1 already blocked everyone else):
--   SEE  : admins see every section; others see only their own section(s).
--          The Production view (section 'production') can also see the
--          dryer hourly draft, QC activity draft and Batch Operator data.
--   SAVE : only the section's own operators (not admins — admins view only).
--          Saved records: insert only (no edit / delete from the website).
--          Drafts: insert / update (and delete where the screen needs it).
--   COA  : unchanged for viewing; saving limited to non-admin QC users.
--   Inactive users (is_active = false) can neither see nor save anything.
BEGIN;

-- 1. Backup of the current rules on these tables (for the rollback)
CREATE TABLE IF NOT EXISTS public.security_backup_policies_step2 AS
  SELECT tablename, policyname, permissive, roles, cmd, qual, with_check, now() AS saved_at
  FROM pg_policies
  WHERE schemaname = 'public' AND tablename IN ('dryer_logs','dryer_hourly_draft','quality_control_records','qc_activity_draft','qc_fg_moisture_readings','qc_fg_sieve_readings','fg_shared_draft','coa_draft','coa_issued','coa_batch_entry','process_job_cards','batch_traceability','slurry_consumption','operator_shared_draft','slurry_operator_job_cards','slurry_operator_motor_amp','thermopack_job_cards','motor_amp_status','thermopack_hourly_draft','thermopack_jobcard_draft','thermopack_motor_draft');
ALTER TABLE public.security_backup_policies_step2 ENABLE ROW LEVEL SECURITY;

-- 2. Helper functions
-- Helper: can the logged-in user SEE this section's data?
--   active user AND (admin OR the section is in their app_users.sections)
CREATE OR REPLACE FUNCTION public.jsci_can_view(p_key text)
  RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $f$
  SELECT EXISTS (
    SELECT 1 FROM public.app_users u
    WHERE u.is_active
      AND regexp_replace(u.phone, '\D', '', 'g')
          = regexp_replace(coalesce(auth.jwt() ->> 'phone', ''), '\D', '', 'g')
      AND (u.role = 'admin' OR u.sections ?| ARRAY[p_key, 'all'])
  );
$f$;

-- Helper: can the logged-in user SAVE this section's data?
--   active user AND NOT admin (admins are view-only) AND the section is theirs
CREATE OR REPLACE FUNCTION public.jsci_can_edit(p_key text)
  RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $f$
  SELECT EXISTS (
    SELECT 1 FROM public.app_users u
    WHERE u.is_active
      AND regexp_replace(u.phone, '\D', '', 'g')
          = regexp_replace(coalesce(auth.jwt() ->> 'phone', ''), '\D', '', 'g')
      AND u.role <> 'admin'
      AND u.sections ?| ARRAY[p_key, 'all']
  );
$f$;

REVOKE ALL ON FUNCTION public.jsci_can_view(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.jsci_can_edit(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.jsci_can_view(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.jsci_can_edit(text) TO authenticated, service_role;

-- 3. Remove the current rules on these tables
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tablename, policyname FROM pg_policies
           WHERE schemaname = 'public' AND tablename IN ('dryer_logs','dryer_hourly_draft','quality_control_records','qc_activity_draft','qc_fg_moisture_readings','qc_fg_sieve_readings','fg_shared_draft','coa_draft','coa_issued','coa_batch_entry','process_job_cards','batch_traceability','slurry_consumption','operator_shared_draft','slurry_operator_job_cards','slurry_operator_motor_amp','thermopack_job_cards','motor_amp_status','thermopack_hourly_draft','thermopack_jobcard_draft','thermopack_motor_draft') LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', r.policyname, r.tablename);
  END LOOP;
END $$;

-- 4. New rules
CREATE POLICY jsci_dryer_logs_select ON public.dryer_logs FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view('dryer')));
CREATE POLICY jsci_dryer_logs_insert ON public.dryer_logs FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit('dryer')));
CREATE POLICY jsci_dryer_hourly_draft_select ON public.dryer_hourly_draft FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view('dryer')) OR (SELECT public.jsci_can_view('production')));
CREATE POLICY jsci_dryer_hourly_draft_insert ON public.dryer_hourly_draft FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit('dryer')));
CREATE POLICY jsci_dryer_hourly_draft_update ON public.dryer_hourly_draft FOR UPDATE TO authenticated USING ((SELECT public.jsci_can_edit('dryer'))) WITH CHECK ((SELECT public.jsci_can_edit('dryer')));
CREATE POLICY jsci_quality_control_records_select ON public.quality_control_records FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view('quality')));
CREATE POLICY jsci_quality_control_records_insert ON public.quality_control_records FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit('quality')));
CREATE POLICY jsci_qc_activity_draft_select ON public.qc_activity_draft FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view('quality')) OR (SELECT public.jsci_can_view('production')));
CREATE POLICY jsci_qc_activity_draft_insert ON public.qc_activity_draft FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit('quality')));
CREATE POLICY jsci_qc_activity_draft_update ON public.qc_activity_draft FOR UPDATE TO authenticated USING ((SELECT public.jsci_can_edit('quality'))) WITH CHECK ((SELECT public.jsci_can_edit('quality')));
CREATE POLICY jsci_qc_fg_moisture_readings_select ON public.qc_fg_moisture_readings FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view('quality')));
CREATE POLICY jsci_qc_fg_moisture_readings_insert ON public.qc_fg_moisture_readings FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit('quality')));
CREATE POLICY jsci_qc_fg_moisture_readings_update ON public.qc_fg_moisture_readings FOR UPDATE TO authenticated USING ((SELECT public.jsci_can_edit('quality'))) WITH CHECK ((SELECT public.jsci_can_edit('quality')));
CREATE POLICY jsci_qc_fg_sieve_readings_select ON public.qc_fg_sieve_readings FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view('quality')));
CREATE POLICY jsci_qc_fg_sieve_readings_insert ON public.qc_fg_sieve_readings FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit('quality')));
CREATE POLICY jsci_qc_fg_sieve_readings_update ON public.qc_fg_sieve_readings FOR UPDATE TO authenticated USING ((SELECT public.jsci_can_edit('quality'))) WITH CHECK ((SELECT public.jsci_can_edit('quality')));
CREATE POLICY jsci_fg_shared_draft_select ON public.fg_shared_draft FOR SELECT TO authenticated USING ((SELECT public.is_qc_user()));
CREATE POLICY jsci_fg_shared_draft_insert ON public.fg_shared_draft FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit('quality')));
CREATE POLICY jsci_fg_shared_draft_update ON public.fg_shared_draft FOR UPDATE TO authenticated USING ((SELECT public.jsci_can_edit('quality'))) WITH CHECK ((SELECT public.jsci_can_edit('quality')));
CREATE POLICY jsci_coa_draft_select ON public.coa_draft FOR SELECT TO authenticated USING ((SELECT public.is_qc_user()));
CREATE POLICY jsci_coa_draft_insert ON public.coa_draft FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit('quality')));
CREATE POLICY jsci_coa_draft_update ON public.coa_draft FOR UPDATE TO authenticated USING ((SELECT public.jsci_can_edit('quality'))) WITH CHECK ((SELECT public.jsci_can_edit('quality')));
CREATE POLICY jsci_coa_issued_select ON public.coa_issued FOR SELECT TO authenticated USING ((SELECT public.is_qc_user()));
CREATE POLICY jsci_coa_issued_insert ON public.coa_issued FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit('quality')));
CREATE POLICY jsci_coa_batch_entry_select ON public.coa_batch_entry FOR SELECT TO authenticated USING ((SELECT public.is_qc_user()));
CREATE POLICY jsci_coa_batch_entry_insert ON public.coa_batch_entry FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit('quality')));
CREATE POLICY jsci_coa_batch_entry_update ON public.coa_batch_entry FOR UPDATE TO authenticated USING ((SELECT public.jsci_can_edit('quality'))) WITH CHECK ((SELECT public.jsci_can_edit('quality')));
CREATE POLICY jsci_coa_batch_entry_delete ON public.coa_batch_entry FOR DELETE TO authenticated USING ((SELECT public.jsci_can_edit('quality')) AND EXISTS (SELECT 1 FROM public.coa_draft d WHERE d.id = coa_batch_entry.coa_draft_id AND d.finalized = false));
CREATE POLICY jsci_process_job_cards_select ON public.process_job_cards FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view('batch')) OR (SELECT public.jsci_can_view('production')));
CREATE POLICY jsci_process_job_cards_insert ON public.process_job_cards FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit('batch')));
CREATE POLICY jsci_batch_traceability_select ON public.batch_traceability FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view('batch')) OR (SELECT public.jsci_can_view('production')));
CREATE POLICY jsci_batch_traceability_insert ON public.batch_traceability FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit('batch')));
CREATE POLICY jsci_slurry_consumption_select ON public.slurry_consumption FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view('batch')) OR (SELECT public.jsci_can_view('production')));
CREATE POLICY jsci_slurry_consumption_insert ON public.slurry_consumption FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit('batch')));
CREATE POLICY jsci_operator_shared_draft_select ON public.operator_shared_draft FOR SELECT TO authenticated USING ((section = ANY (ARRAY['batch_job_card','batch_traceability','slurry_consumption']) AND ((SELECT public.jsci_can_view('batch')) OR (SELECT public.jsci_can_view('production')))) OR (section = ANY (ARRAY['slurry_mills','slurry_motor']) AND (SELECT public.jsci_can_view('slurry'))));
CREATE POLICY jsci_operator_shared_draft_insert ON public.operator_shared_draft FOR INSERT TO authenticated WITH CHECK ((section = ANY (ARRAY['batch_job_card','batch_traceability','slurry_consumption']) AND (SELECT public.jsci_can_edit('batch'))) OR (section = ANY (ARRAY['slurry_mills','slurry_motor']) AND (SELECT public.jsci_can_edit('slurry'))));
CREATE POLICY jsci_operator_shared_draft_update ON public.operator_shared_draft FOR UPDATE TO authenticated USING ((section = ANY (ARRAY['batch_job_card','batch_traceability','slurry_consumption']) AND (SELECT public.jsci_can_edit('batch'))) OR (section = ANY (ARRAY['slurry_mills','slurry_motor']) AND (SELECT public.jsci_can_edit('slurry')))) WITH CHECK ((section = ANY (ARRAY['batch_job_card','batch_traceability','slurry_consumption']) AND (SELECT public.jsci_can_edit('batch'))) OR (section = ANY (ARRAY['slurry_mills','slurry_motor']) AND (SELECT public.jsci_can_edit('slurry'))));
CREATE POLICY jsci_operator_shared_draft_delete ON public.operator_shared_draft FOR DELETE TO authenticated USING ((section = ANY (ARRAY['batch_job_card','batch_traceability','slurry_consumption']) AND (SELECT public.jsci_can_edit('batch'))) OR (section = ANY (ARRAY['slurry_mills','slurry_motor']) AND (SELECT public.jsci_can_edit('slurry'))));
CREATE POLICY jsci_slurry_operator_job_cards_select ON public.slurry_operator_job_cards FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view('slurry')));
CREATE POLICY jsci_slurry_operator_job_cards_insert ON public.slurry_operator_job_cards FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit('slurry')));
CREATE POLICY jsci_slurry_operator_motor_amp_select ON public.slurry_operator_motor_amp FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view('slurry')));
CREATE POLICY jsci_slurry_operator_motor_amp_insert ON public.slurry_operator_motor_amp FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit('slurry')));
CREATE POLICY jsci_thermopack_job_cards_select ON public.thermopack_job_cards FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view('thermopack')));
CREATE POLICY jsci_thermopack_job_cards_insert ON public.thermopack_job_cards FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit('thermopack')));
CREATE POLICY jsci_motor_amp_status_select ON public.motor_amp_status FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view('thermopack')));
CREATE POLICY jsci_motor_amp_status_insert ON public.motor_amp_status FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit('thermopack')));
CREATE POLICY jsci_thermopack_hourly_draft_select ON public.thermopack_hourly_draft FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view('thermopack')));
CREATE POLICY jsci_thermopack_hourly_draft_insert ON public.thermopack_hourly_draft FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit('thermopack')));
CREATE POLICY jsci_thermopack_hourly_draft_update ON public.thermopack_hourly_draft FOR UPDATE TO authenticated USING ((SELECT public.jsci_can_edit('thermopack'))) WITH CHECK ((SELECT public.jsci_can_edit('thermopack')));
CREATE POLICY jsci_thermopack_hourly_draft_delete ON public.thermopack_hourly_draft FOR DELETE TO authenticated USING ((SELECT public.jsci_can_edit('thermopack')));
CREATE POLICY jsci_thermopack_jobcard_draft_select ON public.thermopack_jobcard_draft FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view('thermopack')));
CREATE POLICY jsci_thermopack_jobcard_draft_insert ON public.thermopack_jobcard_draft FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit('thermopack')));
CREATE POLICY jsci_thermopack_jobcard_draft_update ON public.thermopack_jobcard_draft FOR UPDATE TO authenticated USING ((SELECT public.jsci_can_edit('thermopack'))) WITH CHECK ((SELECT public.jsci_can_edit('thermopack')));
CREATE POLICY jsci_thermopack_jobcard_draft_delete ON public.thermopack_jobcard_draft FOR DELETE TO authenticated USING ((SELECT public.jsci_can_edit('thermopack')));
CREATE POLICY jsci_thermopack_motor_draft_select ON public.thermopack_motor_draft FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view('thermopack')));
CREATE POLICY jsci_thermopack_motor_draft_insert ON public.thermopack_motor_draft FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit('thermopack')));
CREATE POLICY jsci_thermopack_motor_draft_update ON public.thermopack_motor_draft FOR UPDATE TO authenticated USING ((SELECT public.jsci_can_edit('thermopack'))) WITH CHECK ((SELECT public.jsci_can_edit('thermopack')));
CREATE POLICY jsci_thermopack_motor_draft_delete ON public.thermopack_motor_draft FOR DELETE TO authenticated USING ((SELECT public.jsci_can_edit('thermopack')));

COMMIT;

-- Check: number of new rules per table
SELECT tablename, count(*) AS rules FROM pg_policies
WHERE schemaname = 'public' AND policyname LIKE 'jsci\_%'
GROUP BY tablename ORDER BY tablename;