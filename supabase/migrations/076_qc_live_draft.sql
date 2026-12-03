-- ════════════════════════════════════════════════════════════
-- MIGRATION 076 — qc_live_draft
--
-- Clean replacement for qc_activity_live with simplified structure.
-- Stores live QC drafts as operators fill RM, IP, FG forms.
-- Production → Activity reads this table to show real-time status.
--
-- DESIGN
--   • One row per operator per QC entry being filled.
--   • Dedup key: (uid, tab, batch_no, date)
--   • `values` holds complete form state (all fields operator entered)
--   • `updated_at` tracks last activity time
--   • `saved_at` set when operator clicks Save (then moved to quality_control_records)
--   • Automatic cleanup:
--     - Unsaved drafts: deleted after 12 hours of inactivity
--     - Saved drafts: deleted after save (data moved to quality_control_records)
--
-- SAFETY: additive. No existing tables modified. Re-runnable.
-- ════════════════════════════════════════════════════════════

create table if not exists public.qc_live_draft (
  id               uuid        primary key default gen_random_uuid(),
  uid              text        not null,          -- auth.uid()::text
  tab              text        not null check (tab in ('rm', 'ip', 'fg')),
  batch_no         text        not null default '',
  date             text        not null default '',
  grade            text        not null default '',
  material         text        not null default '', -- for RM: material type
  product          text        not null default '', -- for FG: product type
  values           jsonb       not null default '{}'::jsonb,  -- complete form data
  saved_at         timestamptz,                 -- set when operator saves
  updated_at       timestamptz not null default now(),
  created_at       timestamptz not null default now(),

  -- One live draft row per operator per (tab, batch_no, date)
  unique (uid, tab, batch_no, date)
);

create index if not exists qc_live_draft_updated_idx
  on public.qc_live_draft (updated_at desc);

create index if not exists qc_live_draft_tab_idx
  on public.qc_live_draft (tab, updated_at desc);

create index if not exists qc_live_draft_saved_idx
  on public.qc_live_draft (saved_at desc) where saved_at is not null;

alter table public.qc_live_draft enable row level security;
alter table public.qc_live_draft replica identity full;

-- RLS: any authenticated user can read (Production → Activity is visible to all);
-- only the owning user can write/modify their own row.
drop policy if exists qc_live_draft_select on public.qc_live_draft;
create policy qc_live_draft_select
  on public.qc_live_draft for select
  to authenticated using (true);

drop policy if exists qc_live_draft_insert on public.qc_live_draft;
create policy qc_live_draft_insert
  on public.qc_live_draft for insert
  to authenticated
  with check (uid = auth.uid()::text);

drop policy if exists qc_live_draft_update on public.qc_live_draft;
create policy qc_live_draft_update
  on public.qc_live_draft for update
  to authenticated
  using (uid = auth.uid()::text)
  with check (uid = auth.uid()::text);

drop policy if exists qc_live_draft_delete on public.qc_live_draft;
create policy qc_live_draft_delete
  on public.qc_live_draft for delete
  to authenticated
  using (uid = auth.uid()::text);

grant select, insert, update, delete
  on public.qc_live_draft to authenticated;

-- Enable real-time so Production → Activity updates as operator types
do $$
begin
  begin
    alter publication supabase_realtime add table public.qc_live_draft;
  exception
    when duplicate_object then null;
    when undefined_object then null;
  end;
end $$;

-- Cleanup function: remove rows past their window
-- - Unsaved drafts: 12 hours of inactivity
-- - Saved drafts: immediately (data already moved to quality_control_records)
create or replace function public.qc_live_draft_cleanup()
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.qc_live_draft
  where (saved_at is null and updated_at < now() - interval '12 hours')
     or (saved_at is not null and saved_at < now() - interval '1 second');
$$;

revoke all on function public.qc_live_draft_cleanup() from public;
grant execute on function public.qc_live_draft_cleanup() to authenticated;
