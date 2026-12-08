-- Check the schema of operator_shared_draft table
SELECT column_name, data_type
FROM information_schema.columns
WHERE table_name = 'operator_shared_draft'
ORDER BY ordinal_position;
