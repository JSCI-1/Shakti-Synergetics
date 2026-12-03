-- ═══════════════════════════════════════════════════════════════
-- SECURITY STEP 2 — TEST ONLY (changes NOTHING)
-- Run in: Supabase Dashboard → SQL Editor → New query → Run
--
-- Applies the step 2 rules inside one block, checks what each kind of
-- user can SEE (row counts) and SAVE (true/false), then throws an error
-- on purpose so EVERYTHING is undone. Operators are not affected.
-- The result is an ERROR starting "TEST RESULTS (nothing was changed)".
--
-- Test users: Admin (Test User), Chavan (Chemist), Gajbe (Dryer),
-- Bagul (Batch / Slurry Production), Chaure (Slurry), Yadav (Thermopack).
--
-- Expected:
--   admin_test : sees every table (numbers > 0), save=all false
--   chemist    : qc>0, dryer=0, batch=0, slurry=0, thermo=0, save only quality
--   dryer      : dryer>0, others 0, save only dryer
--   batch      : batch>0 and shared(batch rows), others 0, save only batch
--   slurry     : slurry>0 or 0 if none saved yet, others 0, save only slurry
--   thermopack : thermo>=0, others 0, save only thermopack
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
DO $test$
DECLARE
  r record; u record; msg text := ''; v text; k text;
  tbl text;
  view_tbls text[] := ARRAY['dryer_logs','quality_control_records','process_job_cards',
                            'operator_shared_draft','slurry_operator_job_cards','thermopack_job_cards'];
  short text[]     := ARRAY['dryer','qc','batch','shared','slurry','thermo'];
  keys text[]      := ARRAY['dryer','quality','batch','slurry','thermopack'];
  i int;
BEGIN
  -- ── Same changes as step2_2_APPLY.sql ──
  EXECUTE $h$ CREATE OR REPLACE FUNCTION public.jsci_can_view(p_key text)
  RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $q$
  SELECT EXISTS (
    SELECT 1 FROM public.app_users u
    WHERE u.is_active
      AND regexp_replace(u.phone, '\D', '', 'g')
          = regexp_replace(coalesce(auth.jwt() ->> 'phone', ''), '\D', '', 'g')
      AND (u.role = 'admin' OR u.sections ?| ARRAY[p_key, 'all'])
  );
$q$ $h$;
  EXECUTE $h$ CREATE OR REPLACE FUNCTION public.jsci_can_edit(p_key text)
  RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $q$
  SELECT EXISTS (
    SELECT 1 FROM public.app_users u
    WHERE u.is_active
      AND regexp_replace(u.phone, '\D', '', 'g')
          = regexp_replace(coalesce(auth.jwt() ->> 'phone', ''), '\D', '', 'g')
      AND u.role <> 'admin'
      AND u.sections ?| ARRAY[p_key, 'all']
  );
$q$ $h$;
  EXECUTE $h$ REVOKE ALL ON FUNCTION public.jsci_can_view(text) FROM PUBLIC, anon $h$;
  EXECUTE $h$ REVOKE ALL ON FUNCTION public.jsci_can_edit(text) FROM PUBLIC, anon $h$;
  EXECUTE $h$ GRANT EXECUTE ON FUNCTION public.jsci_can_view(text) TO authenticated, service_role $h$;
  EXECUTE $h$ GRANT EXECUTE ON FUNCTION public.jsci_can_edit(text) TO authenticated, service_role $h$;
  FOR r IN SELECT tablename, policyname FROM pg_policies
           WHERE schemaname = 'public' AND tablename IN ('dryer_logs','dryer_hourly_draft','quality_control_records','qc_activity_draft','qc_fg_moisture_readings','qc_fg_sieve_readings','fg_shared_draft','coa_draft','coa_issued','coa_batch_entry','process_job_cards','batch_traceability','slurry_consumption','operator_shared_draft','slurry_operator_job_cards','slurry_operator_motor_amp','thermopack_job_cards','motor_amp_status','thermopack_hourly_draft','thermopack_jobcard_draft','thermopack_motor_draft') LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', r.policyname, r.tablename);
  END LOOP;
  EXECUTE 'CREATE POLICY jsci_dryer_logs_select ON public.dryer_logs FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view(''dryer'')))';
  EXECUTE 'CREATE POLICY jsci_dryer_logs_insert ON public.dryer_logs FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit(''dryer'')))';
  EXECUTE 'CREATE POLICY jsci_dryer_hourly_draft_select ON public.dryer_hourly_draft FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view(''dryer'')) OR (SELECT public.jsci_can_view(''production'')))';
  EXECUTE 'CREATE POLICY jsci_dryer_hourly_draft_insert ON public.dryer_hourly_draft FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit(''dryer'')))';
  EXECUTE 'CREATE POLICY jsci_dryer_hourly_draft_update ON public.dryer_hourly_draft FOR UPDATE TO authenticated USING ((SELECT public.jsci_can_edit(''dryer''))) WITH CHECK ((SELECT public.jsci_can_edit(''dryer'')))';
  EXECUTE 'CREATE POLICY jsci_quality_control_records_select ON public.quality_control_records FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view(''quality'')))';
  EXECUTE 'CREATE POLICY jsci_quality_control_records_insert ON public.quality_control_records FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit(''quality'')))';
  EXECUTE 'CREATE POLICY jsci_qc_activity_draft_select ON public.qc_activity_draft FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view(''quality'')) OR (SELECT public.jsci_can_view(''production'')))';
  EXECUTE 'CREATE POLICY jsci_qc_activity_draft_insert ON public.qc_activity_draft FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit(''quality'')))';
  EXECUTE 'CREATE POLICY jsci_qc_activity_draft_update ON public.qc_activity_draft FOR UPDATE TO authenticated USING ((SELECT public.jsci_can_edit(''quality''))) WITH CHECK ((SELECT public.jsci_can_edit(''quality'')))';
  EXECUTE 'CREATE POLICY jsci_qc_fg_moisture_readings_select ON public.qc_fg_moisture_readings FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view(''quality'')))';
  EXECUTE 'CREATE POLICY jsci_qc_fg_moisture_readings_insert ON public.qc_fg_moisture_readings FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit(''quality'')))';
  EXECUTE 'CREATE POLICY jsci_qc_fg_moisture_readings_update ON public.qc_fg_moisture_readings FOR UPDATE TO authenticated USING ((SELECT public.jsci_can_edit(''quality''))) WITH CHECK ((SELECT public.jsci_can_edit(''quality'')))';
  EXECUTE 'CREATE POLICY jsci_qc_fg_sieve_readings_select ON public.qc_fg_sieve_readings FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view(''quality'')))';
  EXECUTE 'CREATE POLICY jsci_qc_fg_sieve_readings_insert ON public.qc_fg_sieve_readings FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit(''quality'')))';
  EXECUTE 'CREATE POLICY jsci_qc_fg_sieve_readings_update ON public.qc_fg_sieve_readings FOR UPDATE TO authenticated USING ((SELECT public.jsci_can_edit(''quality''))) WITH CHECK ((SELECT public.jsci_can_edit(''quality'')))';
  EXECUTE 'CREATE POLICY jsci_fg_shared_draft_select ON public.fg_shared_draft FOR SELECT TO authenticated USING ((SELECT public.is_qc_user()))';
  EXECUTE 'CREATE POLICY jsci_fg_shared_draft_insert ON public.fg_shared_draft FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit(''quality'')))';
  EXECUTE 'CREATE POLICY jsci_fg_shared_draft_update ON public.fg_shared_draft FOR UPDATE TO authenticated USING ((SELECT public.jsci_can_edit(''quality''))) WITH CHECK ((SELECT public.jsci_can_edit(''quality'')))';
  EXECUTE 'CREATE POLICY jsci_coa_draft_select ON public.coa_draft FOR SELECT TO authenticated USING ((SELECT public.is_qc_user()))';
  EXECUTE 'CREATE POLICY jsci_coa_draft_insert ON public.coa_draft FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit(''quality'')))';
  EXECUTE 'CREATE POLICY jsci_coa_draft_update ON public.coa_draft FOR UPDATE TO authenticated USING ((SELECT public.jsci_can_edit(''quality''))) WITH CHECK ((SELECT public.jsci_can_edit(''quality'')))';
  EXECUTE 'CREATE POLICY jsci_coa_issued_select ON public.coa_issued FOR SELECT TO authenticated USING ((SELECT public.is_qc_user()))';
  EXECUTE 'CREATE POLICY jsci_coa_issued_insert ON public.coa_issued FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit(''quality'')))';
  EXECUTE 'CREATE POLICY jsci_coa_batch_entry_select ON public.coa_batch_entry FOR SELECT TO authenticated USING ((SELECT public.is_qc_user()))';
  EXECUTE 'CREATE POLICY jsci_coa_batch_entry_insert ON public.coa_batch_entry FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit(''quality'')))';
  EXECUTE 'CREATE POLICY jsci_coa_batch_entry_update ON public.coa_batch_entry FOR UPDATE TO authenticated USING ((SELECT public.jsci_can_edit(''quality''))) WITH CHECK ((SELECT public.jsci_can_edit(''quality'')))';
  EXECUTE 'CREATE POLICY jsci_coa_batch_entry_delete ON public.coa_batch_entry FOR DELETE TO authenticated USING ((SELECT public.jsci_can_edit(''quality'')) AND EXISTS (SELECT 1 FROM public.coa_draft d WHERE d.id = coa_batch_entry.coa_draft_id AND d.finalized = false))';
  EXECUTE 'CREATE POLICY jsci_process_job_cards_select ON public.process_job_cards FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view(''batch'')) OR (SELECT public.jsci_can_view(''production'')))';
  EXECUTE 'CREATE POLICY jsci_process_job_cards_insert ON public.process_job_cards FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit(''batch'')))';
  EXECUTE 'CREATE POLICY jsci_batch_traceability_select ON public.batch_traceability FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view(''batch'')) OR (SELECT public.jsci_can_view(''production'')))';
  EXECUTE 'CREATE POLICY jsci_batch_traceability_insert ON public.batch_traceability FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit(''batch'')))';
  EXECUTE 'CREATE POLICY jsci_slurry_consumption_select ON public.slurry_consumption FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view(''batch'')) OR (SELECT public.jsci_can_view(''production'')))';
  EXECUTE 'CREATE POLICY jsci_slurry_consumption_insert ON public.slurry_consumption FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit(''batch'')))';
  EXECUTE 'CREATE POLICY jsci_operator_shared_draft_select ON public.operator_shared_draft FOR SELECT TO authenticated USING ((section = ANY (ARRAY[''batch_job_card'',''batch_traceability'',''slurry_consumption'']) AND ((SELECT public.jsci_can_view(''batch'')) OR (SELECT public.jsci_can_view(''production'')))) OR (section = ANY (ARRAY[''slurry_mills'',''slurry_motor'']) AND (SELECT public.jsci_can_view(''slurry''))))';
  EXECUTE 'CREATE POLICY jsci_operator_shared_draft_insert ON public.operator_shared_draft FOR INSERT TO authenticated WITH CHECK ((section = ANY (ARRAY[''batch_job_card'',''batch_traceability'',''slurry_consumption'']) AND (SELECT public.jsci_can_edit(''batch''))) OR (section = ANY (ARRAY[''slurry_mills'',''slurry_motor'']) AND (SELECT public.jsci_can_edit(''slurry''))))';
  EXECUTE 'CREATE POLICY jsci_operator_shared_draft_update ON public.operator_shared_draft FOR UPDATE TO authenticated USING ((section = ANY (ARRAY[''batch_job_card'',''batch_traceability'',''slurry_consumption'']) AND (SELECT public.jsci_can_edit(''batch''))) OR (section = ANY (ARRAY[''slurry_mills'',''slurry_motor'']) AND (SELECT public.jsci_can_edit(''slurry'')))) WITH CHECK ((section = ANY (ARRAY[''batch_job_card'',''batch_traceability'',''slurry_consumption'']) AND (SELECT public.jsci_can_edit(''batch''))) OR (section = ANY (ARRAY[''slurry_mills'',''slurry_motor'']) AND (SELECT public.jsci_can_edit(''slurry''))))';
  EXECUTE 'CREATE POLICY jsci_operator_shared_draft_delete ON public.operator_shared_draft FOR DELETE TO authenticated USING ((section = ANY (ARRAY[''batch_job_card'',''batch_traceability'',''slurry_consumption'']) AND (SELECT public.jsci_can_edit(''batch''))) OR (section = ANY (ARRAY[''slurry_mills'',''slurry_motor'']) AND (SELECT public.jsci_can_edit(''slurry''))))';
  EXECUTE 'CREATE POLICY jsci_slurry_operator_job_cards_select ON public.slurry_operator_job_cards FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view(''slurry'')))';
  EXECUTE 'CREATE POLICY jsci_slurry_operator_job_cards_insert ON public.slurry_operator_job_cards FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit(''slurry'')))';
  EXECUTE 'CREATE POLICY jsci_slurry_operator_motor_amp_select ON public.slurry_operator_motor_amp FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view(''slurry'')))';
  EXECUTE 'CREATE POLICY jsci_slurry_operator_motor_amp_insert ON public.slurry_operator_motor_amp FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit(''slurry'')))';
  EXECUTE 'CREATE POLICY jsci_thermopack_job_cards_select ON public.thermopack_job_cards FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view(''thermopack'')))';
  EXECUTE 'CREATE POLICY jsci_thermopack_job_cards_insert ON public.thermopack_job_cards FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit(''thermopack'')))';
  EXECUTE 'CREATE POLICY jsci_motor_amp_status_select ON public.motor_amp_status FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view(''thermopack'')))';
  EXECUTE 'CREATE POLICY jsci_motor_amp_status_insert ON public.motor_amp_status FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit(''thermopack'')))';
  EXECUTE 'CREATE POLICY jsci_thermopack_hourly_draft_select ON public.thermopack_hourly_draft FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view(''thermopack'')))';
  EXECUTE 'CREATE POLICY jsci_thermopack_hourly_draft_insert ON public.thermopack_hourly_draft FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit(''thermopack'')))';
  EXECUTE 'CREATE POLICY jsci_thermopack_hourly_draft_update ON public.thermopack_hourly_draft FOR UPDATE TO authenticated USING ((SELECT public.jsci_can_edit(''thermopack''))) WITH CHECK ((SELECT public.jsci_can_edit(''thermopack'')))';
  EXECUTE 'CREATE POLICY jsci_thermopack_hourly_draft_delete ON public.thermopack_hourly_draft FOR DELETE TO authenticated USING ((SELECT public.jsci_can_edit(''thermopack'')))';
  EXECUTE 'CREATE POLICY jsci_thermopack_jobcard_draft_select ON public.thermopack_jobcard_draft FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view(''thermopack'')))';
  EXECUTE 'CREATE POLICY jsci_thermopack_jobcard_draft_insert ON public.thermopack_jobcard_draft FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit(''thermopack'')))';
  EXECUTE 'CREATE POLICY jsci_thermopack_jobcard_draft_update ON public.thermopack_jobcard_draft FOR UPDATE TO authenticated USING ((SELECT public.jsci_can_edit(''thermopack''))) WITH CHECK ((SELECT public.jsci_can_edit(''thermopack'')))';
  EXECUTE 'CREATE POLICY jsci_thermopack_jobcard_draft_delete ON public.thermopack_jobcard_draft FOR DELETE TO authenticated USING ((SELECT public.jsci_can_edit(''thermopack'')))';
  EXECUTE 'CREATE POLICY jsci_thermopack_motor_draft_select ON public.thermopack_motor_draft FOR SELECT TO authenticated USING ((SELECT public.jsci_can_view(''thermopack'')))';
  EXECUTE 'CREATE POLICY jsci_thermopack_motor_draft_insert ON public.thermopack_motor_draft FOR INSERT TO authenticated WITH CHECK ((SELECT public.jsci_can_edit(''thermopack'')))';
  EXECUTE 'CREATE POLICY jsci_thermopack_motor_draft_update ON public.thermopack_motor_draft FOR UPDATE TO authenticated USING ((SELECT public.jsci_can_edit(''thermopack''))) WITH CHECK ((SELECT public.jsci_can_edit(''thermopack'')))';
  EXECUTE 'CREATE POLICY jsci_thermopack_motor_draft_delete ON public.thermopack_motor_draft FOR DELETE TO authenticated USING ((SELECT public.jsci_can_edit(''thermopack'')))';

  -- ── What each user can see and save ──
  FOR u IN SELECT * FROM (VALUES ('admin_test','919076424559'), ('chemist','919209298250'), ('dryer','918806344546'), ('batch','919767572550'), ('slurry','918087133065'), ('thermopack','917900168519')) AS x(label, phone) LOOP
    PERFORM set_config('request.jwt.claims',
      json_build_object('role','authenticated','phone',u.phone)::text, true);
    PERFORM set_config('role', 'authenticated', true);
    msg := msg || E'\n' || u.label || ': see';
    FOR i IN 1 .. array_length(view_tbls, 1) LOOP
      BEGIN
        EXECUTE format('SELECT count(*)::text FROM public.%I', view_tbls[i]) INTO v;
      EXCEPTION WHEN insufficient_privilege THEN v := 'blocked';
      END;
      msg := msg || ' ' || short[i] || '=' || v;
    END LOOP;
    msg := msg || ' | save';
    FOREACH k IN ARRAY keys LOOP
      SELECT public.jsci_can_edit(k)::text INTO v;
      msg := msg || ' ' || k || '=' || v;
    END LOOP;
    PERFORM set_config('role', 'none', true);
  END LOOP;

  RAISE EXCEPTION 'TEST RESULTS (nothing was changed): %', msg;
END $test$;