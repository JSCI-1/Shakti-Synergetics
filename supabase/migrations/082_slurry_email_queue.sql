-- ════════════════════════════════════════════════════════════════════════════
-- MIGRATION 082 — slurry_email_queue + slurry_half_report
--
-- Tables for Slurry Operator report emails:
--   • slurry_half_report: stores Sand Milling Details data temporarily
--   • slurry_email_queue: dedup + retry queue for send-slurry-email Edge Function
--
-- RLS policies:
--   • slurry_half_report: authenticated users (operators) can INSERT/SELECT
--   • slurry_email_queue: service_role (Edge Function) can INSERT/SELECT/UPDATE
--
-- Safe to re-run — all statements use if not exists / drop if exists.
-- ════════════════════════════════════════════════════════════════════════════

-- ── slurry_half_report table ─────────────────────────────────────────────────
-- Stores Sand Milling Details data (job_card_data) for report generation.
-- Keyed by date (unique per date). Operators write to this after saving Job Card.

create table if not exists public.slurry_half_report (
  id BIGSERIAL PRIMARY KEY,
  date TEXT NOT NULL UNIQUE,
  operator_id TEXT,
  job_card_data JSONB,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

create index if not exists idx_slurry_half_report_date 
  on public.slurry_half_report(date);

-- Enable RLS for slurry_half_report
alter table public.slurry_half_report enable row level security;

-- Drop existing policies (safe to re-run)
drop policy if exists "authenticated_all_slurry_half_report" on public.slurry_half_report;

-- Allow authenticated users (operators) to INSERT and SELECT
create policy "authenticated_all_slurry_half_report"
  on public.slurry_half_report
  for all
  to authenticated
  using (true)
  with check (true);

-- ── slurry_email_queue table ─────────────────────────────────────────────────
-- Dedup + retry queue for send-slurry-email Edge Function.
-- Same schema as qc_email_queue and batch_email_queue.

create table if not exists public.slurry_email_queue (
  id BIGSERIAL PRIMARY KEY,
  dedup_key TEXT NOT NULL UNIQUE,
  subject TEXT,
  payload JSONB,
  status TEXT DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  retry_count INT DEFAULT 0,
  error TEXT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  last_tried_at TIMESTAMP WITH TIME ZONE,
  next_retry_at TIMESTAMP WITH TIME ZONE
);

create index if not exists idx_slurry_email_queue_status 
  on public.slurry_email_queue(status, next_retry_at)
  where status = 'pending';

-- Enable RLS for slurry_email_queue
alter table public.slurry_email_queue enable row level security;

-- Drop existing policy (safe to re-run)
drop policy if exists "service_role_all_slurry_email_queue" on public.slurry_email_queue;

-- Allow only service_role (Edge Functions) to access
create policy "service_role_all_slurry_email_queue"
  on public.slurry_email_queue
  for all
  to service_role
  using (true)
  with check (true);

-- ════════════════════════════════════════════════════════════════════════════
