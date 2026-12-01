-- MIGRATION 070 - Production > Activity: live Quality Control feed (RM / IP / FG)
-- Run in: Supabase Dashboard > SQL Editor > New query.
--
-- WHAT IT DOES
--   Creates qc_live_activity. While a chemist fills the Quality Control form
--   (Raw Material, In-Process or Finished Goods), the form is mirrored here as
--   one row per record being entered, in the SAME `values` shape that is saved
--   to quality_control_records. Production > Activity reads it and shows the
--   whole read-only form live.
--
--   saved = false  -> record still being entered ("live")
--                     visible while last_activity_at is within 12 hours.
--   saved = true   -> the chemist clicked the final Save (set by the website)
--                     visible for 36 hours from saved_at.
--   A reset / cleared form deletes its unsaved row immediately.
--
-- SAFETY: additive. Creates one new table + one cleanup function. Does not touch
-- quality_control_records, qc_activity_draft, the Google Sheets sync/outbox or
-- any trigger. Re-runnable.

create table if not exists public.qc_live_activity (
  id               uuid primary key,
  tab              text        not null check (tab in ('rm','ip','fg')),
  tested_by        text,
  "values"         jsonb       not null default '{}'::jsonb,
  saved            boolean     not null default false,
  saved_at         timestamptz,
  last_activity_at timestamptz not null default now(),
  created_at       timestamptz not null default now()
);

create index if not exists qc_live_activity_activity_idx on public.qc_live_activity (last_activity_at desc);
create index if not exists qc_live_activity_saved_idx    on public.qc_live_activity (saved, saved_at desc);

alter table public.qc_live_activity enable row level security;
alter table public.qc_live_activity replica identity full;

-- RLS: same access model as qc_activity_draft after the security hardening
-- (jsci_can_view / jsci_can_edit) when those helpers exist; otherwise any
-- authenticated user (matches the earlier migration 020 behaviour).
do $$
begin
  drop policy if exists jsci_qc_live_activity_select on public.qc_live_activity;
  drop policy if exists jsci_qc_live_activity_insert on public.qc_live_activity;
  drop policy if exists jsci_qc_live_activity_update on public.qc_live_activity;
  drop policy if exists jsci_qc_live_activity_delete on public.qc_live_activity;

  if to_regprocedure('public.jsci_can_view(text)') is not null
     and to_regprocedure('public.jsci_can_edit(text)') is not null then
    create policy jsci_qc_live_activity_select on public.qc_live_activity
      for select to authenticated
      using ((select public.jsci_can_view('quality')) or (select public.jsci_can_view('production')));
    create policy jsci_qc_live_activity_insert on public.qc_live_activity
      for insert to authenticated
      with check ((select public.jsci_can_edit('quality')));
    create policy jsci_qc_live_activity_update on public.qc_live_activity
      for update to authenticated
      using ((select public.jsci_can_edit('quality')))
      with check ((select public.jsci_can_edit('quality')));
    create policy jsci_qc_live_activity_delete on public.qc_live_activity
      for delete to authenticated
      using ((select public.jsci_can_edit('quality')));
  else
    create policy jsci_qc_live_activity_select on public.qc_live_activity
      for select to authenticated using (true);
    create policy jsci_qc_live_activity_insert on public.qc_live_activity
      for insert to authenticated with check (true);
    create policy jsci_qc_live_activity_update on public.qc_live_activity
      for update to authenticated using (true) with check (true);
    create policy jsci_qc_live_activity_delete on public.qc_live_activity
      for delete to authenticated using (true);
  end if;
end $$;

grant select, insert, update, delete on public.qc_live_activity to authenticated;

-- Housekeeping: remove rows past their window (unsaved > 12 h idle, saved > 36 h).
-- The website calls this best-effort when the Quality Control form opens; the
-- Activity page also ignores expired rows by itself, so this is only tidying.
create or replace function public.qc_live_cleanup()
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.qc_live_activity
  where (saved = false and last_activity_at < now() - interval '12 hours')
     or (saved = true  and coalesce(saved_at, last_activity_at) < now() - interval '36 hours');
$$;
revoke all on function public.qc_live_cleanup() from public;
grant execute on function public.qc_live_cleanup() to authenticated;

-- Realtime so Production > Activity updates as the chemist types.
do $$
begin
  begin
    alter publication supabase_realtime add table public.qc_live_activity;
  exception
    when duplicate_object then null;   -- already in the publication
    when undefined_object then null;   -- publication absent: enable Realtime in the dashboard
  end;
end $$;
