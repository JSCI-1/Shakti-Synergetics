-- Floor Incharge Table
-- Stores data for Daily Repacking, Screening, and Dispatch
-- Two-stage save: draft (real-time as you type) → finalized (permanent save)
-- Multi-user: all floor incharge users share the same draft workspace
-- Last-write-wins: whoever edits a field last, their value is stored

-- Drop existing table and related objects cleanly before recreating
DROP TRIGGER IF EXISTS floor_incharge_updated_at ON floor_incharge;
DROP FUNCTION IF EXISTS floor_incharge_set_updated_at();
DROP TABLE IF EXISTS floor_incharge CASCADE;

CREATE TABLE floor_incharge (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Who owns/created this row
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  
  -- User's name (stored for display in records view)
  user_name TEXT,

  -- Shared workspace key — all floor incharge users use the same value 'floor_incharge'
  -- This allows all operators to see each other's draft rows
  workspace_id TEXT NOT NULL DEFAULT 'floor_incharge',

  -- Which user created this row
  created_by UUID REFERENCES auth.users(id),

  -- Last-write-wins: track who edited last and when
  last_edited_by UUID REFERENCES auth.users(id),
  last_edited_at TIMESTAMP DEFAULT NOW(),

  -- Table type: which section this record belongs to
  table_type TEXT NOT NULL CHECK (table_type IN ('daily_repacking', 'screening', 'dispatch')),

  -- Save status tracking
  -- 'draft'     = real-time save as you type (shared, visible to all operators)
  -- 'finalized' = permanently saved (only visible to the user who finalized)
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'finalized')),
  is_permanent BOOLEAN NOT NULL DEFAULT FALSE,

  -- Common fields
  date TEXT,
  material_grade TEXT,
  batch_no TEXT,

  -- Daily Repacking specific fields
  old_brand TEXT,
  old_packing TEXT,
  new_brand TEXT,
  new_packing TEXT,
  input TEXT,
  output TEXT,
  loss TEXT,

  -- Screening specific fields
  input_quantity TEXT,
  granules TEXT,
  fines TEXT,
  process_loss TEXT,

  -- Dispatch specific fields
  vehicle_no TEXT,
  customer_name TEXT,
  packing_size TEXT,
  no_of_bags TEXT,
  total_quantity TEXT,

  -- Timestamps
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW(),
  finalized_at TIMESTAMP
);

-- ── Auto-update updated_at on every row change (last-write-wins timestamp) ──
CREATE OR REPLACE FUNCTION floor_incharge_set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER floor_incharge_updated_at
BEFORE UPDATE ON floor_incharge
FOR EACH ROW EXECUTE FUNCTION floor_incharge_set_updated_at();

-- ── Row Level Security ────────────────────────────────────────────────────────
ALTER TABLE floor_incharge ENABLE ROW LEVEL SECURITY;

-- SELECT:
--   Draft rows  → visible to ALL authenticated users (shared workspace)
--   Finalized rows → visible only to the user who finalized
CREATE POLICY "floor_incharge_select"
ON floor_incharge
FOR SELECT
TO authenticated
USING (
  (status = 'draft')
  OR
  (status = 'finalized' AND user_id = auth.uid())
);

-- INSERT: any authenticated user can insert (no user_id check needed — let app handle it)
CREATE POLICY "floor_incharge_insert"
ON floor_incharge
FOR INSERT
TO authenticated
WITH CHECK (true);

-- UPDATE: any authenticated user can update draft rows (last-write-wins)
--         only owner can update their finalized rows
CREATE POLICY "floor_incharge_update"
ON floor_incharge
FOR UPDATE
TO authenticated
USING (
  (status = 'draft')
  OR
  (status = 'finalized' AND user_id = auth.uid())
)
WITH CHECK (
  (status = 'draft')
  OR
  (status = 'finalized' AND user_id = auth.uid())
);

-- DELETE: only the row creator can delete
CREATE POLICY "floor_incharge_delete"
ON floor_incharge
FOR DELETE
TO authenticated
USING (auth.uid() = user_id);

-- ── Indexes for fast queries ──────────────────────────────────────────────────
CREATE INDEX floor_incharge_workspace_idx       ON floor_incharge(workspace_id);
CREATE INDEX floor_incharge_table_type_idx      ON floor_incharge(table_type);
CREATE INDEX floor_incharge_status_idx          ON floor_incharge(status);
CREATE INDEX floor_incharge_workspace_type_idx  ON floor_incharge(workspace_id, table_type, status);
CREATE INDEX floor_incharge_user_id_idx         ON floor_incharge(user_id);

-- ── Required for Supabase Realtime to broadcast full row on UPDATE/DELETE ────
-- Without this, UPDATE events only carry changed columns and DELETE events
-- carry no column data at all, so the Realtime handler cannot identify rows.
ALTER TABLE floor_incharge REPLICA IDENTITY FULL;
