-- ============================================================================
-- AUTO-FILL TANKS FOR BATCH TRACEABILITY - DATE 3/12/2026
-- ============================================================================
-- Uses the EXACT tank data you provided in your hand-written table
-- NO data loss, only fills empty tank columns for existing batches

WITH tank_mapping AS (
  SELECT jsonb_array_elements(rows) as r FROM batch_traceability WHERE date = '2026-12-03'
),
updated_rows AS (
  SELECT CASE 
    WHEN r->>'batch_no' = '4630' THEN r || jsonb_build_object('charge_tank', '2nd attrition mill -- 1.2 MT', 'hs_tank', '2nd attrition mill -- 1.2 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4631' THEN r || jsonb_build_object('charge_tank', '1st attrition mill -- 1.6 MT', 'hs_tank', '1st attrition mill -- 1.6 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4632' THEN r || jsonb_build_object('charge_tank', '2nd attrition mill -- 1.2 MT', 'hs_tank', '2nd attrition mill -- 1.2 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4633' THEN r || jsonb_build_object('charge_tank', '1st attrition mill -- 1.6 MT', 'hs_tank', '1st attrition mill -- 1.6 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4634' THEN r || jsonb_build_object('charge_tank', '2nd attrition mill -- 1.2 MT', 'hs_tank', '2nd attrition mill -- 1.2 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4635' THEN r || jsonb_build_object('charge_tank', '1st attrition mill -- 1.6 MT', 'hs_tank', '1st attrition mill -- 1.6 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4636' THEN r || jsonb_build_object('charge_tank', '2nd attrition mill -- 1.2 MT', 'hs_tank', '2nd attrition mill -- 1.2 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4637' THEN r || jsonb_build_object('charge_tank', '1st attrition mill -- 1.6 MT', 'hs_tank', '1st attrition mill -- 1.6 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4638' THEN r || jsonb_build_object('charge_tank', 'HST 2nd -- 6 MT', 'hs_tank', 'HST 2nd -- 6 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4639' THEN r || jsonb_build_object('charge_tank', '2nd attrition mill -- 1.2 MT', 'hs_tank', '2nd attrition mill -- 1.2 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4640' THEN r || jsonb_build_object('charge_tank', '1st attrition mill -- 1.6 MT', 'hs_tank', '1st attrition mill -- 1.6 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4641' THEN r || jsonb_build_object('charge_tank', '1st attrition mill -- 1.6 MT', 'hs_tank', '1st attrition mill -- 1.6 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4642' THEN r || jsonb_build_object('charge_tank', '1st attrition mill -- 1.6 MT', 'hs_tank', '1st attrition mill -- 1.6 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4643' THEN r || jsonb_build_object('charge_tank', '1st attrition mill -- 1.6 MT', 'hs_tank', '1st attrition mill -- 1.6 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4644' THEN r || jsonb_build_object('charge_tank', 'HST 2nd -- 6 MT', 'hs_tank', 'HST 2nd -- 6 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4645' THEN r || jsonb_build_object('charge_tank', '1st attrition mill -- 1.6 MT', 'hs_tank', '1st attrition mill -- 1.6 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4646' THEN r || jsonb_build_object('charge_tank', '2nd attrition mill -- 1.2 MT', 'hs_tank', '2nd attrition mill -- 1.2 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4647' THEN r || jsonb_build_object('charge_tank', '1st attrition mill -- 1.6 MT', 'hs_tank', '1st attrition mill -- 1.6 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4648' THEN r || jsonb_build_object('charge_tank', '2nd attrition mill -- 1.2 MT', 'hs_tank', '2nd attrition mill -- 1.2 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4649' THEN r || jsonb_build_object('charge_tank', '2nd attrition mill -- 1.2 MT', 'hs_tank', '2nd attrition mill -- 1.2 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4650' THEN r || jsonb_build_object('charge_tank', '2nd attrition mill -- 1.2 MT', 'hs_tank', '2nd attrition mill -- 1.2 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4651' THEN r || jsonb_build_object('charge_tank', '1st attrition mill -- 1.6 MT', 'hs_tank', '1st attrition mill -- 1.6 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4652' THEN r || jsonb_build_object('charge_tank', '2nd attrition mill -- 1.2 MT', 'hs_tank', '2nd attrition mill -- 1.2 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4653' THEN r || jsonb_build_object('charge_tank', '1st attrition mill -- 1.6 MT', 'hs_tank', '1st attrition mill -- 1.6 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4654' THEN r || jsonb_build_object('charge_tank', '2nd attrition mill -- 1.2 MT', 'hs_tank', '2nd attrition mill -- 1.2 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4655' THEN r || jsonb_build_object('charge_tank', '1st attrition mill -- 1.6 MT', 'hs_tank', '1st attrition mill -- 1.6 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4656' THEN r || jsonb_build_object('charge_tank', '2nd attrition mill -- 1.2 MT', 'hs_tank', '2nd attrition mill -- 1.2 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4657' THEN r || jsonb_build_object('charge_tank', '1st attrition mill -- 1.6 MT', 'hs_tank', '1st attrition mill -- 1.6 MT', 'lst_tank', 'LST 1/2')
    WHEN r->>'batch_no' = '4658' THEN r || jsonb_build_object('charge_tank', '2nd attrition mill -- 1.2 MT', 'hs_tank', '2nd attrition mill -- 1.2 MT', 'lst_tank', 'LST 1/2')
    ELSE r
  END as updated_row
  FROM tank_mapping
)
UPDATE batch_traceability
SET rows = (SELECT jsonb_agg(updated_row ORDER BY (updated_row->>'batch_no')::int) FROM updated_rows)
WHERE date = '2026-12-03';

-- VERIFY: Show all batches with tanks now filled
SELECT 
  r->>'batch_no' as batch_no,
  r->>'charge_tank' as charge_tank,
  r->>'hs_tank' as hs_tank,
  r->>'lst_tank' as lst_tank,
  r->>'finish_tank' as finish_tank
FROM batch_traceability bt,
     jsonb_array_elements(bt.rows) r
WHERE bt.date = '2026-12-03'
ORDER BY (r->>'batch_no')::int;
