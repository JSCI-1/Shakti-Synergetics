-- ═══════════════════════════════════════════════════════════════
-- SECURITY STEP 3 — TEST ONLY (changes NOTHING)
-- Run in: Supabase Dashboard → SQL Editor → New query → Run
-- Applies step 3 inside one block, checks, then undoes everything.
-- The result is an ERROR starting "TEST RESULTS (nothing was changed)".
--
-- Expected:
--   anon_qc_in_process = blocked   (today: 14 rows readable without login)
--   anon_dryer_logs    = blocked
--   chemist_qc_in_process = 14,  admin_qc_in_process = 14,  dryer_qc_in_process = 0
--   dryer_dryer_logs   = 61 (or more)        chemist_can_save_quality = true
--   trigger_still_runs = 2   (proves saves still fire their triggers)
-- ═══════════════════════════════════════════════════════════════
DO $test$
DECLARE r record; msg text := ''; v text;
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

  -- ── Checks ──
  PERFORM set_config('role', 'anon', true);
  BEGIN SELECT count(*)::text INTO v FROM public.qc_in_process; EXCEPTION WHEN insufficient_privilege THEN v := 'blocked'; END; msg := msg || ' | anon_qc_in_process=' || v;
  BEGIN SELECT count(*)::text INTO v FROM public.dryer_logs;    EXCEPTION WHEN insufficient_privilege THEN v := 'blocked'; END; msg := msg || ' | anon_dryer_logs=' || v;
  PERFORM set_config('role', 'none', true);

  PERFORM set_config('request.jwt.claims', '{"role":"authenticated","phone":"919209298250"}', true);  -- chemist
  PERFORM set_config('role', 'authenticated', true);
  BEGIN SELECT count(*)::text INTO v FROM public.qc_in_process; EXCEPTION WHEN insufficient_privilege THEN v := 'BLOCKED(!)'; END; msg := msg || ' | chemist_qc_in_process=' || v;
  BEGIN SELECT public.jsci_can_edit('quality')::text INTO v;     EXCEPTION WHEN insufficient_privilege THEN v := 'BLOCKED(!)'; END; msg := msg || ' | chemist_can_save_quality=' || v;
  PERFORM set_config('role', 'none', true);

  PERFORM set_config('request.jwt.claims', '{"role":"authenticated","phone":"919076424559"}', true);  -- admin
  PERFORM set_config('role', 'authenticated', true);
  BEGIN SELECT count(*)::text INTO v FROM public.qc_in_process; EXCEPTION WHEN insufficient_privilege THEN v := 'BLOCKED(!)'; END; msg := msg || ' | admin_qc_in_process=' || v;
  PERFORM set_config('role', 'none', true);

  PERFORM set_config('request.jwt.claims', '{"role":"authenticated","phone":"918806344546"}', true);  -- dryer
  PERFORM set_config('role', 'authenticated', true);
  BEGIN SELECT count(*)::text INTO v FROM public.qc_in_process; EXCEPTION WHEN insufficient_privilege THEN v := 'BLOCKED(!)'; END; msg := msg || ' | dryer_qc_in_process=' || v;
  BEGIN SELECT count(*)::text INTO v FROM public.dryer_logs;    EXCEPTION WHEN insufficient_privilege THEN v := 'BLOCKED(!)'; END; msg := msg || ' | dryer_dryer_logs=' || v;
  PERFORM set_config('role', 'none', true);

  -- Trigger check on a scratch table (removed again by the final error)
  EXECUTE 'CREATE TABLE public._jsci_trg_test (x int)';
  EXECUTE 'CREATE FUNCTION public._jsci_trg_fn() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $f$ BEGIN NEW.x := NEW.x + 1; RETURN NEW; END $f$';
  EXECUTE 'CREATE TRIGGER _jsci_trg BEFORE INSERT ON public._jsci_trg_test FOR EACH ROW EXECUTE FUNCTION public._jsci_trg_fn()';
  EXECUTE 'REVOKE EXECUTE ON FUNCTION public._jsci_trg_fn() FROM PUBLIC, anon, authenticated';
  EXECUTE 'GRANT INSERT, SELECT ON public._jsci_trg_test TO authenticated';
  PERFORM set_config('role', 'authenticated', true);
  BEGIN
    EXECUTE 'INSERT INTO public._jsci_trg_test VALUES (1) RETURNING x::text' INTO v;
  EXCEPTION WHEN OTHERS THEN v := 'FAILED(!) ' || SQLERRM;
  END;
  msg := msg || ' | trigger_still_runs=' || v;
  PERFORM set_config('role', 'none', true);

  RAISE EXCEPTION 'TEST RESULTS (nothing was changed): %', msg;
END $test$;