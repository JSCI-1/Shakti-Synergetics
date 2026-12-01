-- MIGRATION 071 - Production > Activity: bring EXISTING entries into the new
-- live Quality Control format (run AFTER 070_qc_live_activity.sql).
-- Run in: Supabase Dashboard > SQL Editor > New query.
--
-- WHY: Production > Activity now reads qc_live_activity (migration 070). Entries
-- that were already showing before that change lived in the old feed
-- (qc_activity_draft) and were not copied across, so they disappeared.
--
-- WHAT IT COPIES (safe to run more than once - ids are deterministic and
-- existing rows are never overwritten):
--   1. SAVED records: every quality_control_records row (RM / IP / FG) created in
--      the last 36 hours becomes a "saved" card with its FULL form data, shown
--      for the remainder of its 36 hours (counted from when it was saved).
--   2. Old live Finished Goods entries (qc_activity_draft) from the last 12 hours
--      that were never saved. These only ever held a summary (batch, moisture
--      readings, sieve readings, suspensibility), so their card shows those
--      parts. They follow the new rule: not saved -> they drop off 12 hours after
--      their last update.
--
-- Does not modify or delete anything in quality_control_records or
-- qc_activity_draft.

-- 1) Saved records from the last 36 hours --------------------------------------
insert into public.qc_live_activity (id, tab, tested_by, "values", saved, saved_at, last_activity_at, created_at)
select
  md5('qcr:' || q.id::text)::uuid,
  q.tab,
  q.tested_by,
  coalesce(q.values, '{}'::jsonb),
  true,
  q.created_at,
  q.created_at,
  q.created_at
from public.quality_control_records q
where q.tab in ('rm', 'ip', 'fg')
  and q.created_at > now() - interval '36 hours'
on conflict (id) do nothing;

-- 2) Old live FG entries (never saved) from the last 12 hours -------------------
insert into public.qc_live_activity (id, tab, tested_by, "values", saved, saved_at, last_activity_at, created_at)
select
  md5('draft:' || coalesce(a.dryer,'') || '|' || a.log_date::text || '|' || coalesce(a.grade,'') || '|' || coalesce(a.batch_no,''))::uuid,
  'fg',
  a.tested_by,
  jsonb_strip_nulls(jsonb_build_object(
    'date',               a.log_date::text,
    'batch_no',           a.batch_no,
    'product',            'sulphur80wdg',
    'grade',              case when a.grade = 'normal' then null else a.grade end,
    'dryer',              a.dryer,
    'tested_by',          a.tested_by,
    'fg_moisture',        a.moisture_pct::text,
    'fg_moisture_log',    coalesce(a.moisture_log, '[]'::jsonb),
    'fg_wetSieve_log',    coalesce(a.wet_sieve_log, '[]'::jsonb),
    'fg_drySieve_log',    coalesce(a.dry_sieve_log, '[]'::jsonb),
    'fg_susp',            a.suspensibility_pct::text,
    'fg_susp_sample_time', a.susp_sample_time,
    'fg_susp_bag_no',     a.susp_bag_no
  )),
  false,
  null,
  a.last_saved_at,
  coalesce(a.went_live_at, a.last_saved_at)
from public.qc_activity_draft a
where a.last_saved_at > now() - interval '12 hours'
  and not exists (
    -- skip batches that were already saved (they are covered by step 1)
    select 1 from public.quality_control_records q
    where q.tab = 'fg'
      and lower(trim(q.values->>'batch_no')) = lower(trim(a.batch_no))
      and (q.values->>'date') = a.log_date::text
      and lower(coalesce(nullif(q.values->>'grade',''), 'normal')) = lower(a.grade)
  )
on conflict (id) do nothing;
