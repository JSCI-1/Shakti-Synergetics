-- ═══════════════════════════════════════════════════════════════
-- SECURITY STEP 1 — TEST ONLY (changes NOTHING)
-- Run in: Supabase Dashboard → SQL Editor → New query → Run
--
-- Applies the Step 1 lock-down inside one block, checks what an
-- anonymous visitor and a logged-in user can see, then throws an error
-- on purpose so EVERYTHING is undone. Operators are not affected.
--
-- The result appears as an ERROR message starting with
-- "TEST RESULTS (nothing was changed)". That is expected.
--
-- Expected:
--   anon_*            = 0 or blocked   (no access without login)
--   auth_dryer_logs   = same number as today (61 or more)
--   auth_qc_records   = same number as today (127 or more)
--   auth_own_user     = 1              (a user sees only their own row)
--   anon_can_run_*    = false
--   auth_can_run_associate = true      (Thermopack screen still works)
-- ═══════════════════════════════════════════════════════════════
DO $$
DECLARE
  r     record;
  msg   text := '';
  v     text;
  sync_fns text[] := array['sheets_sync_claim_batch','sheets_sync_requeue_dryer_v2',
    'sheets_sync_requeue_qc','sheets_sync_requeue_qc_fg','sheets_sync_requeue_qc_ip',
    'sheets_sync_requeue_qc_rm','thermopack_sheets_sync_claim_batch'];
BEGIN
  -- ── Same changes as step1_2_APPLY.sql ──
  FOR r IN SELECT tablename, policyname FROM pg_policies
           WHERE schemaname = 'public' AND roles = array['anon']::name[] LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', r.policyname, r.tablename);
  END LOOP;
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proname = ANY (sync_fns) LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.sig);
  END LOOP;
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proname = 'thermopack_associate_hourly' LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', r.sig);
  END LOOP;

  -- ── Checks as an anonymous visitor (no login) ──
  PERFORM set_config('role', 'anon', true);
  BEGIN SELECT count(*)::text INTO v FROM public.app_users;               EXCEPTION WHEN insufficient_privilege THEN v := 'blocked'; END; msg := msg || ' | anon_app_users=' || v;
  BEGIN SELECT count(*)::text INTO v FROM public.otp_codes;               EXCEPTION WHEN insufficient_privilege THEN v := 'blocked'; END; msg := msg || ' | anon_otp_codes=' || v;
  BEGIN SELECT count(*)::text INTO v FROM public.dryer_logs;              EXCEPTION WHEN insufficient_privilege THEN v := 'blocked'; END; msg := msg || ' | anon_dryer_logs=' || v;
  BEGIN SELECT count(*)::text INTO v FROM public.quality_control_records; EXCEPTION WHEN insufficient_privilege THEN v := 'blocked'; END; msg := msg || ' | anon_qc_records=' || v;
  BEGIN SELECT count(*)::text INTO v FROM public.operator_shared_draft;   EXCEPTION WHEN insufficient_privilege THEN v := 'blocked'; END; msg := msg || ' | anon_shared_draft=' || v;
  BEGIN SELECT count(*)::text INTO v FROM public.daily_production;        EXCEPTION WHEN insufficient_privilege THEN v := 'blocked'; END; msg := msg || ' | anon_daily_production=' || v;
  PERFORM set_config('role', 'none', true);

  -- ── Checks as a logged-in user (the Admin test account) ──
  PERFORM set_config('request.jwt.claims',
    json_build_object('role', 'authenticated', 'phone', '919076424559')::text, true);
  PERFORM set_config('role', 'authenticated', true);
  BEGIN SELECT count(*)::text INTO v FROM public.dryer_logs;              EXCEPTION WHEN insufficient_privilege THEN v := 'BLOCKED(!)'; END; msg := msg || ' | auth_dryer_logs=' || v;
  BEGIN SELECT count(*)::text INTO v FROM public.quality_control_records; EXCEPTION WHEN insufficient_privilege THEN v := 'BLOCKED(!)'; END; msg := msg || ' | auth_qc_records=' || v;
  BEGIN SELECT count(*)::text INTO v FROM public.operator_shared_draft;   EXCEPTION WHEN insufficient_privilege THEN v := 'BLOCKED(!)'; END; msg := msg || ' | auth_shared_draft=' || v;
  BEGIN SELECT count(*)::text INTO v FROM public.app_users;               EXCEPTION WHEN insufficient_privilege THEN v := 'BLOCKED(!)'; END; msg := msg || ' | auth_own_user=' || v;
  PERFORM set_config('role', 'none', true);

  -- ── Who can run the functions ──
  SELECT bool_or(has_function_privilege('anon', p.oid, 'EXECUTE'))::text INTO v
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = ANY (sync_fns);
  msg := msg || ' | anon_can_run_sync_fns=' || v;
  SELECT bool_or(has_function_privilege('anon', p.oid, 'EXECUTE'))::text INTO v
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'thermopack_associate_hourly';
  msg := msg || ' | anon_can_run_associate=' || v;
  SELECT bool_and(has_function_privilege('authenticated', p.oid, 'EXECUTE'))::text INTO v
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'thermopack_associate_hourly';
  msg := msg || ' | auth_can_run_associate=' || v;

  -- Undo everything above
  RAISE EXCEPTION 'TEST RESULTS (nothing was changed): %', msg;
END $$;
