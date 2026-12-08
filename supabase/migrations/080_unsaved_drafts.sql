-- ═══════════════════════════════════════════════════════════════════════════
-- Migration 080: Create unsaved_drafts table for data recovery
-- ═══════════════════════════════════════════════════════════════════════════
-- 
-- Purpose:
--   Store temporary unsaved form data in database as backup to localStorage.
--   Prevents data loss from cache clears, browser crashes, device switches.
--   Single unified table for all sections (QC FG/RM/IP, Batch Op, etc.)
--
-- Table: unsaved_drafts
--   - uid: User ID (from auth.users)
--   - section: qc_fg, qc_rm, qc_ip, batch_job_card, batch_traceability, 
--             slurry_consumption, slurry_operator_mills, slurry_operator_motor
--   - identity_key: Unique identifier (date|batch|product|grade|dryer)
--   - draft_data: Complete form state as JSONB
--   - created_at: When draft was first created
--   - last_updated_at: When draft was last modified
--   - expires_at: Auto-delete after 30 days of inactivity
--
-- RLS: Users see only their own unsaved_drafts (auth.uid() = uid)
--
-- Auto-cleanup: Delete old drafts after 30 days via scheduled trigger
--
-- ═══════════════════════════════════════════════════════════════════════════

-- Create the unsaved_drafts table
create table if not exists public.unsaved_drafts (
  id uuid primary key default gen_random_uuid(),
  uid uuid not null,                          -- User ID from auth.users (tracks who last edited)
  section text not null,                      -- qc_fg, qc_rm, qc_ip, batch_job_card, etc.
  identity_key text not null,                 -- Unique per section (date|batch|product|grade|dryer) — batch-level, not operator-specific
  draft_data jsonb not null,                  -- Complete form state
  created_at timestamp with time zone default now(),
  last_updated_at timestamp with time zone default now(),
  expires_at timestamp with time zone,        -- Auto-delete after 30 days
  
  -- Unique constraint: one draft per section per identity (shared across all operators)
  constraint unsaved_drafts_unique_section_identity 
    unique(section, identity_key)
);

-- Create indexes for performance
create index if not exists idx_unsaved_drafts_uid 
  on public.unsaved_drafts(uid);

create index if not exists idx_unsaved_drafts_section 
  on public.unsaved_drafts(section);

create index if not exists idx_unsaved_drafts_uid_section_identity 
  on public.unsaved_drafts(uid, section, identity_key);

create index if not exists idx_unsaved_drafts_expires 
  on public.unsaved_drafts(expires_at);

-- Enable RLS
alter table public.unsaved_drafts enable row level security;

-- RLS Policy: Authenticated users can see ALL unsaved_drafts (shared collaboration)
-- Multiple operators working on the same batch should see each other's unsaved data
-- This matches the behavior of shared_draft tables (operator_shared_draft, fg_shared_draft, qc_live_draft)
drop policy if exists "authenticated_select_unsaved_drafts" on public.unsaved_drafts;
create policy "authenticated_select_unsaved_drafts"
  on public.unsaved_drafts
  for select
  to authenticated
  using (true);

-- RLS Policy: Authenticated users can insert unsaved_drafts (shared)
drop policy if exists "authenticated_insert_unsaved_drafts" on public.unsaved_drafts;
create policy "authenticated_insert_unsaved_drafts"
  on public.unsaved_drafts
  for insert
  to authenticated
  with check (true);

-- RLS Policy: Authenticated users can update unsaved_drafts (shared, any operator can edit)
drop policy if exists "authenticated_update_unsaved_drafts" on public.unsaved_drafts;
create policy "authenticated_update_unsaved_drafts"
  on public.unsaved_drafts
  for update
  to authenticated
  using (true)
  with check (true);

-- RLS Policy: Authenticated users can delete unsaved_drafts (shared, any operator can delete)
drop policy if exists "authenticated_delete_unsaved_drafts" on public.unsaved_drafts;
create policy "authenticated_delete_unsaved_drafts"
  on public.unsaved_drafts
  for delete
  to authenticated
  using (true);

-- Function to cleanup expired drafts (run via scheduled job)
create or replace function public.cleanup_expired_unsaved_drafts()
returns void as $$
begin
  delete from public.unsaved_drafts 
  where expires_at is not null and expires_at < now();
end;
$$ language plpgsql;

-- Grant execute permission to authenticated role
grant execute on function public.cleanup_expired_unsaved_drafts() to authenticated, service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- Note: Schedule this cleanup function to run daily via Supabase UI:
--   pg_cron extension → cron.schedule('cleanup_unsaved_drafts', '0 2 * * *', 'SELECT cleanup_expired_unsaved_drafts()')
-- ═══════════════════════════════════════════════════════════════════════════
