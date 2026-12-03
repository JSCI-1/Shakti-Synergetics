-- ═══════════════════════════════════════════════════════════════
-- SECURITY STEP 3 — APPLY
-- Run ONLY after step3_1_TEST.sql shows the expected results.
-- Undo with step3_3_ROLLBACK.sql.
--
--   1. QC views (qc_all, qc_raw_materials, qc_in_process, qc_in_process_mills,
--      qc_finished_goods) follow the logged-in user's access rules and are
--      closed to visitors without a login. Nothing in the website or the
--      Google Sheets sync reads these views.
--   2. Trigger functions can't be called directly (saves still work).
--   3. Fixed search_path on the two dryer label helpers.
--   4. Visitors without a login have no rights at all in the database,
--      also for tables/functions created in future.
-- ═══════════════════════════════════════════════════════════════
BEGIN;
DO $$
DECLARE r record;
BEGIN
  -- 1. QC views: obey the caller's access rules (security_invoker) and
  --    are no longer readable without a login.
  FOR r IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind = 'v' AND c.relname = ANY (ARRAY['qc_raw_materials','qc_in_process','qc_in_process_mills','qc_finished_goods','qc_all']) LOOP
    EXECUTE format('ALTER VIEW public.%I SET (security_invoker = true)', r.relname);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon', r.relname);
  END LOOP;

  -- 2. Trigger functions: nobody may call them directly. (Triggers still
  --    fire on save — Postgres does not check EXECUTE when a trigger fires.)
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.prorettype = 'trigger'::regtype LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
  END LOOP;

  -- 3. Label helper functions: fixed search_path
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proname = ANY (ARRAY['_dryer_v2_hourly_labels','_dryer_v2_form_labels']) LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = public, pg_temp', r.sig);
  END LOOP;

  -- 4. Visitors without a login get NO rights at all in the public schema
  --    (defence in depth on top of the step 1 rules), now and for new objects.
  EXECUTE 'REVOKE ALL ON ALL TABLES    IN SCHEMA public FROM anon';
  EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon';
  EXECUTE 'REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM anon, PUBLIC';
  EXECUTE 'GRANT  EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role';
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proname = ANY (ARRAY['is_qc_user','jsci_can_view','jsci_can_edit','thermopack_associate_hourly']) LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', r.sig);
  END LOOP;
  EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES    FROM anon';
  EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon';
  EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM anon, PUBLIC';
END $$;
COMMIT;

-- Check: every value should be false
SELECT
  has_table_privilege('anon', 'public.qc_in_process', 'SELECT')        AS anon_can_read_qc_view,
  has_table_privilege('anon', 'public.dryer_logs', 'SELECT')           AS anon_can_read_dryer_logs,
  (SELECT c.reloptions::text LIKE '%security_invoker=true%' FROM pg_class c
    WHERE c.oid = 'public.qc_in_process'::regclass) = false            AS qc_view_not_fixed;