-- ════════════════════════════════════════════════════════════════════════════
-- MIGRATION 088 — slurry_email_queue_retry_scheduler
--
-- pg_cron job to retry pending slurry emails every 5 minutes.
-- Follows same pattern as send-dryer-email (migration 054) and 
-- send-qc-email (migration 057).
--
-- Safe to re-run — uses cron.unschedule first.
-- ════════════════════════════════════════════════════════════════════════════

-- ── pg_cron job — retries pending slurry emails every 5 minutes ─────────────
-- Unschedule first (ignore the error when the job does not exist yet).
do $$
begin
  perform cron.unschedule('retry-slurry-email-queue');
exception when others then
  null;
end $$;

select cron.schedule(
  'retry-slurry-email-queue',
  '*/5 * * * *',
  $$
    select net.http_post(
      url     := 'https://ueslbvlmzulsoofyucac.supabase.co/functions/v1/send-slurry-email',
      body    := '{"_retry":true}'::jsonb,
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer sb_publishable_hm2crhObn-03oDNKnUjWSg_lBagzdFL'
      )
    );
  $$
);

-- ════════════════════════════════════════════════════════════════════════════
