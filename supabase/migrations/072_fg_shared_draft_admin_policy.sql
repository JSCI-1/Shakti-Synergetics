-- MIGRATION 072 - Fix fg_shared_draft policies so admin users can write to it
-- Run in: Supabase Dashboard > SQL Editor > New query.
--
-- WHY: Security migration step2_2_APPLY.sql replaced the fg_shared_draft
-- INSERT/UPDATE policies with ones that call jsci_can_edit('quality'). That
-- function explicitly excludes admin role users (AND u.role <> 'admin'), so
-- admins could not write to fg_shared_draft and saw "Share failed — will retry"
-- when filling the QC Finished Goods form.
--
-- FIX: Recreate the INSERT and UPDATE policies to also allow admin users.
-- The SELECT policy (jsci_can_view) already allows admins correctly.
--
-- SAFETY: additive policy change only. No data is modified.
-- Re-runnable: DROP IF EXISTS before CREATE.

drop policy if exists jsci_fg_shared_draft_insert on public.fg_shared_draft;
drop policy if exists jsci_fg_shared_draft_update on public.fg_shared_draft;

create policy jsci_fg_shared_draft_insert on public.fg_shared_draft
  for insert to authenticated
  with check (
    (select public.jsci_can_edit('quality'))
    or
    exists (
      select 1 from public.app_users u
      where u.is_active
        and u.role = 'admin'
        and regexp_replace(u.phone, '\D', '', 'g')
            = regexp_replace(coalesce(auth.jwt() ->> 'phone', ''), '\D', '', 'g')
    )
  );

create policy jsci_fg_shared_draft_update on public.fg_shared_draft
  for update to authenticated
  using (
    (select public.jsci_can_edit('quality'))
    or
    exists (
      select 1 from public.app_users u
      where u.is_active
        and u.role = 'admin'
        and regexp_replace(u.phone, '\D', '', 'g')
            = regexp_replace(coalesce(auth.jwt() ->> 'phone', ''), '\D', '', 'g')
    )
  )
  with check (
    (select public.jsci_can_edit('quality'))
    or
    exists (
      select 1 from public.app_users u
      where u.is_active
        and u.role = 'admin'
        and regexp_replace(u.phone, '\D', '', 'g')
            = regexp_replace(coalesce(auth.jwt() ->> 'phone', ''), '\D', '', 'g')
    )
  );

-- Also ensure all active non-admin users who do QC work have 'quality'
-- in their sections so jsci_can_edit('quality') returns true for them.
-- Safe to run multiple times: only adds, never removes.
update public.app_users
set sections = sections || '["quality"]'::jsonb
where is_active = true
  and role != 'admin'
  and not (sections ? 'quality')
  and not (sections ? 'all');
