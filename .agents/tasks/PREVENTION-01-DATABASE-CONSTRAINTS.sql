-- ============================================================================
-- PHASE 1: DATABASE CONSTRAINTS
-- ============================================================================
-- These constraints prevent corruption at the database level
-- Run ONLY after reviewing PREVENTION-PLAN-BATCH-TRACEABILITY.md

-- 1) UNIQUE constraint: Only 1 batch per (date, batch_no)
ALTER TABLE batch_traceability
ADD CONSTRAINT uq_batch_traceability_date_batchno
UNIQUE (date, COALESCE(data->>'batch_no', ''));

-- 2) CHECK constraint: batch_no cannot be empty
ALTER TABLE batch_traceability
ADD CONSTRAINT check_no_empty_batch_in_rows
CHECK (
  NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(data->'rows') as r 
    WHERE (r->>'batch_no' = '' OR r->>'batch_no' IS NULL)
  )
);

-- 3) CHECK constraint: Valid time sequences (start < stop)
ALTER TABLE batch_traceability
ADD CONSTRAINT check_valid_time_sequences
CHECK (
  NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(data->'rows') as r 
    WHERE 
      (r->>'charge_start' >= r->>'charge_stop') OR
      (r->>'hs_start' >= r->>'hs_stop') OR
      (r->>'lst_start' >= r->>'lst_stop') OR
      (r->>'s1_start' >= r->>'s1_stop') OR
      (r->>'s2_start' >= r->>'s2_stop')
  )
);

-- 4) CHECK constraint: Tank columns not empty
ALTER TABLE batch_traceability
ADD CONSTRAINT check_tanks_not_empty
CHECK (
  NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(data->'rows') as r 
    WHERE 
      (r->>'charge_tank' = '' OR r->>'charge_tank' IS NULL) OR
      (r->>'hs_tank' = '' OR r->>'hs_tank' IS NULL) OR
      (r->>'finish_tank' = '' OR r->>'finish_tank' IS NULL)
  )
);

-- Verify constraints are added
SELECT constraint_name, constraint_type
FROM information_schema.table_constraints
WHERE table_name = 'batch_traceability'
AND constraint_name LIKE 'uq_batch%' OR constraint_name LIKE 'check_%';
