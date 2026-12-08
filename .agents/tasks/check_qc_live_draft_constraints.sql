-- Check what constraints exist on qc_live_draft
SELECT constraint_name, constraint_type
FROM information_schema.table_constraints
WHERE table_name = 'qc_live_draft' AND table_schema = 'public';
