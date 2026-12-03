-- ════════════════════════════════════════════════════════════
-- MIGRATION 075 — batch_email_queue
--
-- Dedup + retry queue for the send-batch-email Edge Function.
-- Same schema as qc_email_queue (migration 057) so the retry
-- logic is identical. Separate table so batch and QC queues
-- never interfere with each other.
--
-- Run in: Supabase Dashboard → SQL Editor → New query
-- ════════════════════════════════════════════════════════════
create table if not exists public.batch_email_queue (
  id            bigint generated always as identity primary key,
  created_at    timestamptz not null default now(),
  dedup_key     text        not null unique,
  kind          text        not null,   -- 'process' | 'traceability' | 'consumption'
  subject       text,
  payload       jsonb       not null default '{}'::jsonb,
  status        text        not null default 'pending',  -- pending | sent | failed
  retry_count   int         not null default 0,
  last_tried_at timestamptz,
  next_retry_at timestamptz,
  error         text
);

create index if not exists batch_email_queue_status_idx
  on public.batch_email_queue (status, next_retry_at)
  where status = 'pending';

alter table public.batch_email_queue enable row level security;

-- Only the Edge Function (service_role) reads and writes this table.
-- No browser-facing policies needed.
-- Drop existing policy if it exists (safe to re-run)
drop policy if exists "service_role_all_batch_email_queue" on public.batch_email_queue;

create policy "service_role_all_batch_email_queue"
  on public.batch_email_queue
  for all
  to service_role
  using (true)
  with check (true);

-- ── Verify ───────────────────────────────────────────────────
select column_name, data_type
from information_schema.columns
where table_schema = 'public'
  and table_name   = 'batch_email_queue'
order by ordinal_position;
