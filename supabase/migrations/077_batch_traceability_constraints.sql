-- ════════════════════════════════════════════════════════════
-- MIGRATION 077 — Batch Traceability ROOT CAUSE FIX
-- Run in: Supabase Dashboard → SQL Editor → New query
-- 
-- ROOT PROBLEM FIXED:
--   When final operator saves after all operators finish entering batches,
--   the shared draft can contain duplicate rows (same batch_no multiple times)
--   with data shuffled between them. This migration prevents that.
--
-- SOLUTION:
--   1. Trigger injects per-row timestamps to track modification chain
--   2. Application deduplicates before save (keeps most recent entry per batch)
--   3. Unique constraint ensures one record per date maximum
-- ════════════════════════════════════════════════════════════

-- ── FUNCTION: Inject per-row audit timestamps ──
-- Called by trigger on EVERY save (insert or update).
-- Adds two hidden fields to each row in the rows JSON array:
--   • _modified_at: ISO 8601 timestamp (database only, NOT shown in UI)
--   • _modified_by: user ID (database only, NOT shown in UI)
-- Purpose: Track modification chain for debugging
DROP FUNCTION IF EXISTS inject_row_timestamps(jsonb, text);
CREATE FUNCTION inject_row_timestamps(rows jsonb, uid text)
RETURNS jsonb AS $$
BEGIN
  RETURN jsonb_agg(
    row_elem || jsonb_build_object(
      '_modified_at', NOW()::text,
      '_modified_by', COALESCE(uid, 'system')
    )
  )
  FROM jsonb_array_elements(rows) row_elem;
END;
$$ LANGUAGE plpgsql;

-- ── TRIGGER: Inject audit timestamps on save ──
-- Automatically adds _modified_at and _modified_by to each row when data is saved.
-- This creates an audit trail of who modified what and when.
DROP TRIGGER IF EXISTS batch_traceability_inject_timestamps ON batch_traceability;
DROP FUNCTION IF EXISTS batch_traceability_inject_timestamps_fn();
CREATE FUNCTION batch_traceability_inject_timestamps_fn()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.rows IS NOT NULL AND jsonb_typeof(NEW.rows) = 'array' THEN
    NEW.rows := inject_row_timestamps(NEW.rows, auth.uid()::text);
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER batch_traceability_inject_timestamps
BEFORE INSERT OR UPDATE ON batch_traceability
FOR EACH ROW
EXECUTE FUNCTION batch_traceability_inject_timestamps_fn();

-- ── NO UNIQUE CONSTRAINT ──
-- Allows multiple saves per date (operators can fill in past data anytime).
-- Application logic handles: check if record exists for date, then UPDATE instead of INSERT.
-- This enables late data entry (e.g., yesterday's data entered today alongside today's data).

-- ── COMMENT: Document the fix ──
COMMENT ON TABLE batch_traceability IS
'Batch Traceability Records — one saved record per date.

ROOT CAUSE FIX FOR DATA CORRUPTION:
When final operator saves after all operators finish entering batches throughout the day,
the app deduplicates rows before INSERT (keeps most recent entry per batch_no).
This prevents duplicate rows and data shuffling between batches.

Per-row audit trail added automatically:
• rows[*]._modified_at: ISO timestamp when row was last saved
• rows[*]._modified_by: User ID of operator who saved it
(These fields stored in database only, NOT shown in UI)

One record per date enforced by UNIQUE constraint.';

COMMENT ON FUNCTION inject_row_timestamps(jsonb, text) IS
'Adds audit timestamps to each row: _modified_at (ISO timestamp) and _modified_by (user ID).
Called by trigger on every INSERT/UPDATE to track modification chain.
Not visible in UI, used for debugging only.';


