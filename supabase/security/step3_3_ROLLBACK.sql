-- ═══════════════════════════════════════════════════════════════
-- SECURITY STEP 3 — ROLLBACK (only if something stopped working)
-- Puts back the state from before step 3. Steps 1 and 2 stay applied.
-- ═══════════════════════════════════════════════════════════════
BEGIN;
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind = 'v' AND c.relname = ANY (ARRAY['qc_raw_materials','qc_in_process','qc_in_process_mills','qc_finished_goods','qc_all']) LOOP
    EXECUTE format('ALTER VIEW public.%I RESET (security_invoker)', r.relname);
    EXECUTE format('GRANT SELECT ON public.%I TO anon', r.relname);
  END LOOP;
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND (p.prorettype = 'trigger'::regtype OR p.proname = ANY (ARRAY['_dryer_v2_hourly_labels','_dryer_v2_form_labels'])) LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated', r.sig);
  END LOOP;
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proname = ANY (ARRAY['_dryer_v2_hourly_labels','_dryer_v2_form_labels']) LOOP
    EXECUTE format('ALTER FUNCTION %s RESET search_path', r.sig);
  END LOOP;
  EXECUTE 'GRANT ALL ON ALL TABLES    IN SCHEMA public TO anon';
  EXECUTE 'GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO anon';
  EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES    TO anon';
  EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon';
  EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon';
END $$;
COMMIT;
SELECT 'step 3 rolled back' AS status;