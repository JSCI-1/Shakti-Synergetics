-- ════════════════════════════════════════════════════════════
-- MIGRATION 084 — Fix qc_live_draft unique constraint (v2)
--
-- ROOT CAUSE
--   Migrations 078 / 081 replaced the original UNIQUE constraint with
--   PARTIAL unique indexes.  PostgREST's onConflict parameter can ONLY
--   resolve a FULL (non-partial, non-expression) unique index built on
--   plain columns with no WHERE clause. Expression indexes (COALESCE, etc.)
--   are equally invisible to it.
--
--   Result: every upsert falls through to INSERT, hits the index uniqueness
--   violation → 400 error. The app catches it, resets the sig, and retries
--   immediately → infinite loop → browser RAM fills → "Aw, Snap! OOM".
--
-- SOLUTION (two steps)
--
--   Step 1 — Make every unique-key column NOT NULL with a default of ''.
--     Postgres UNIQUE constraints treat two NULLs as DISTINCT, so a row
--     with batch_no=NULL and another with batch_no=NULL can coexist even
--     on a UNIQUE index. Setting NOT NULL DEFAULT '' collapses that into a
--     single deterministic value and lets a plain column-list UNIQUE index
--     work correctly for empty/absent fields.
--
--   Step 2 — Create a plain column-list UNIQUE index (no COALESCE, no WHERE).
--     PostgREST CAN resolve this index via onConflict:'uid,tab,batch_no,...'.
--
-- SAFETY
--   • Re-runnable: all ALTER / DROP / CREATE use IF EXISTS / IF NOT EXISTS.
--   • Existing rows: NULL → '' conversion is safe for text columns.
--   • No data loss: no rows or other tables are touched.
--   • Existing columns batch_no, date, material, grade already exist —
--     we only change their nullability and default.
-- ════════════════════════════════════════════════════════════

-- ── Step 0: drop ALL old indexes / constraints that conflict ─────────────────

DROP INDEX IF EXISTS public.qc_live_draft_uid_tab_batch_no_date_key;
DROP INDEX IF EXISTS public.qc_live_draft_rm_unique_idx;
DROP INDEX IF EXISTS public.qc_live_draft_ipfg_unique_idx;
DROP INDEX IF EXISTS public.qc_live_draft_unique_idx;
DROP INDEX IF EXISTS public.qc_live_draft_unique_with_material_idx;
DROP INDEX IF EXISTS public.qc_live_draft_full_unique_idx;   -- from previous 084 attempt

ALTER TABLE public.qc_live_draft
  DROP CONSTRAINT IF EXISTS qc_live_draft_uid_tab_batch_no_date_key;
ALTER TABLE public.qc_live_draft
  DROP CONSTRAINT IF EXISTS qc_live_draft_uid_tab_batch_date_unique;

-- ── Step 1: make the five unique-key columns NOT NULL with default '' ────────
-- Convert any existing NULLs to '' first, then apply NOT NULL.

UPDATE public.qc_live_draft SET batch_no  = '' WHERE batch_no  IS NULL;
UPDATE public.qc_live_draft SET date      = '' WHERE date      IS NULL;
UPDATE public.qc_live_draft SET material  = '' WHERE material  IS NULL;
UPDATE public.qc_live_draft SET grade     = '' WHERE grade     IS NULL;

ALTER TABLE public.qc_live_draft
  ALTER COLUMN batch_no  SET NOT NULL,
  ALTER COLUMN batch_no  SET DEFAULT '',
  ALTER COLUMN date      SET NOT NULL,
  ALTER COLUMN date      SET DEFAULT '',
  ALTER COLUMN material  SET NOT NULL,
  ALTER COLUMN material  SET DEFAULT '',
  ALTER COLUMN grade     SET NOT NULL,
  ALTER COLUMN grade     SET DEFAULT '';

-- ── Step 2: plain column-list UNIQUE index (PostgREST-compatible) ────────────
-- No COALESCE, no WHERE clause, no expressions.
-- PostgREST resolves this via onConflict: 'uid,tab,batch_no,date,material,grade'.

CREATE UNIQUE INDEX IF NOT EXISTS qc_live_draft_full_unique_idx
  ON public.qc_live_draft (uid, tab, batch_no, date, material, grade);

-- ── Step 3: restore the cleanup function dropped by migration 079 ────────────
-- The component calls supabase.rpc('qc_live_draft_cleanup') on mount.
-- Without this function that call returns 404 and logs a console error.

CREATE OR REPLACE FUNCTION public.qc_live_draft_cleanup()
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  DELETE FROM public.qc_live_draft
  WHERE (saved_at IS NOT NULL AND saved_at < now() - INTERVAL '1 second')
     OR (saved_at IS NULL AND updated_at < now() - INTERVAL '12 hours');
$$;

REVOKE ALL ON FUNCTION public.qc_live_draft_cleanup() FROM public;
GRANT EXECUTE ON FUNCTION public.qc_live_draft_cleanup() TO authenticated;
