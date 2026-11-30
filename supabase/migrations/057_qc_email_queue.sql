-- ─────────────────────────────────────────────────────────────────────────────
-- 057_qc_email_queue.sql
--
-- Queue + retry for the Quality Control report emails (Edge Function
-- send-qc-email). Completely separate from the dryer's email_queue and its
-- retry job — those are NOT touched.
--
--   • dedup_key is UNIQUE: an identical report is never emailed twice.
--   • A pg_cron job retries pending rows every 5 minutes, up to 3 attempts.
--
-- Safe to re-run — all statements use if not exists / drop if exists.
-- ─────────────────────────────────────────────────────────────────────────────

create table if not exists public.qc_email_queue (
  id            bigserial     primary key,
  created_at    timestamptz   not null default now(),
  last_tried_at timestamptz,
  next_retry_at timestamptz   not null default now(),
  retry_count   int           not null default 0,
  status        text          not null default 'pending'
                              check (status in ('pending', 'sent', 'failed')),
  error         text,
  kind          text          check (kind in ('rm', 'ip', 'fg')),
  subject       text,
  dedup_key     text          not null,
  payload       jsonb         not null
);

create unique index if not exists qc_email_queue_dedup_key_uniq
  on public.qc_email_queue (dedup_key);

create index if not exists qc_email_queue_pending_idx
  on public.qc_email_queue (next_retry_at)
  where status = 'pending';

-- Only the service role (Edge Functions) can read/write this table.
alter table public.qc_email_queue enable row level security;

drop policy if exists "service role full access" on public.qc_email_queue;
create policy "service role full access"
  on public.qc_email_queue
  for all
  to service_role
  using (true)
  with check (true);

-- ── pg_cron job — retries pending QC emails every 5 minutes ─────────────────
-- Unschedule first (ignore the error when the job does not exist yet).
do $$
begin
  perform cron.unschedule('retry-qc-email-queue');
exception when others then
  null;
end $$;

select cron.schedule(
  'retry-qc-email-queue',
  '*/5 * * * *',
  $$
    select net.http_post(
      url     := 'https://ueslbvlmzulsoofyucac.supabase.co/functions/v1/send-qc-email',
      body    := '{"_retry":true}'::jsonb,
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer sb_publishable_hm2crhObn-03oDNKnUjWSg_lBagzdFL'
      )
    );
  $$
);
