-- ════════════════════════════════════════════════════════════
-- MIGRATION 074 — Fix Patalpure Hemant Jagannath sections
--
-- His sections were accidentally set to include "quality" in
-- addition to "batch". He is a Batch Operator and must only
-- see the Batch Operator section.
--
-- Run in: Supabase Dashboard → SQL Editor → New query
-- ════════════════════════════════════════════════════════════

UPDATE public.app_users
SET sections = '["batch"]'::jsonb
WHERE phone = '+918830331070';

-- ── Verify ───────────────────────────────────────────────────
SELECT phone, name, role, sections
FROM public.app_users
WHERE phone = '+918830331070';
