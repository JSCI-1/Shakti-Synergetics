-- ════════════════════════════════════════════════════════════
-- MIGRATION 073 — qc_activity_live
--
-- One row per active QC entry (RM / IP / FG) being filled or
-- recently saved. Production → Activity reads this table to show
-- real-time QC status alongside Dryer and Batch Operator records.
--
-- DESIGN
--   • One row per (uid, tab, batch_no, date, dryer).
--     dryer is '' for RM and IP (no dryer concept there).
--   • `values`  holds the full form snapshot — same shape as
--     quality_control_records.values — updated on every field
--     change while the operator types (debounced, state-only,
--     no DOM reading).
--   • `saved`   flips to true when the operator clicks Save and
--     the record lands in quality_control_records. The row then
--     stays visible for 36 hours from `saved_at`.
--   • Unsaved rows expire after 12 hours of inactivity.
--   • Deduplication key: (uid, tab, batch_no, date, dryer).
--     A later upsert on the same key replaces the previous row.
--
-- SAFETY: additive. No existing table is changed. Re-runnable.
-- ════════════════════════════════════════════════════════════

create table if not exists public.qc_activity_live (
  id               uuid        primary key default gen_random_uuid(),
  uid              text        not null,          -- auth.uid()::text
  tab              text        not null check (tab in ('rm','ip','fg')),
  batch_no         text        not null default '',
  date             text        not null default '',
  dryer            text        not null default '', -- '' for rm/ip
  grade            text        not null default '', -- '' for rm/ip
  values           jsonb       not null default '{}'::jsonb,
  saved            boolean     not null default false,
  saved_at         timestamptz,
  updated_at       timestamptz not null default now(),

  -- One live row per operator per (tab, batch_no, date, dryer).
  unique (uid, tab, batch_no, date, dryer)
);

create index if not exists qc_activity_live_updated_idx
  on public.qc_activity_live (updated_at desc);

create index if not exists qc_activity_live_saved_idx
  on public.qc_activity_live (saved, saved_at desc);

alter table public.qc_activity_live enable row level security;
alter table public.qc_activity_live replica identity full;

-- RLS: any authenticated user can read (Production → Activity is
-- visible to all); only the owning user can write their own row.
drop policy if exists qc_activity_live_select on public.qc_activity_live;
create policy qc_activity_live_select
  on public.qc_activity_live for select
  to authenticated using (true);

drop policy if exists qc_activity_live_insert on public.qc_activity_live;
create policy qc_activity_live_insert
  on public.qc_activity_live for insert
  to authenticated
  with check (uid = auth.uid()::text);

drop policy if exists qc_activity_live_update on public.qc_activity_live;
create policy qc_activity_live_update
  on public.qc_activity_live for update
  to authenticated
  using  (uid = auth.uid()::text)
  with check (uid = auth.uid()::text);

drop policy if exists qc_activity_live_delete on public.qc_activity_live;
create policy qc_activity_live_delete
  on public.qc_activity_live for delete
  to authenticated
  using (uid = auth.uid()::text);

grant select, insert, update, delete
  on public.qc_activity_live to authenticated;

-- Realtime so Production → Activity updates as the operator types.
do $$
begin
  begin
    alter publication supabase_realtime add table public.qc_activity_live;
  exception
    when duplicate_object then null;
    when undefined_object then null;
  end;
end $$;

-- Housekeeping function: remove rows past their window.
-- Called by the website when QC form opens (best-effort).
create or replace function public.qc_activity_live_cleanup()
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.qc_activity_live
  where (saved = false and updated_at  < now() - interval '12 hours')
     or (saved = true  and saved_at    < now() - interval '36 hours')
     or (saved = true  and saved_at is null
         and updated_at < now() - interval '36 hours');
$$;
revoke all on function public.qc_activity_live_cleanup() from public;
grant execute on function public.qc_activity_live_cleanup() to authenticated;
