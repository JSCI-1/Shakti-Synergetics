-- MIGRATION 068 - Production > Activity: live Batch Operator feed
-- Adds the Batch Operator tables to the Supabase Realtime publication so the
-- Production > Activity page updates as soon as an operator types or saves.
-- Additive and re-runnable: no table, data, RLS or trigger change.
-- (The page also refreshes every 15 s, so it still works if this is not run.)
do $$
declare t text;
begin
  foreach t in array array['operator_shared_draft','process_job_cards','batch_traceability','slurry_consumption']
  loop
    begin
      execute format('alter publication supabase_realtime add table %I', t);
    exception
      when duplicate_object then null;   -- already in the publication
      when undefined_object then null;   -- publication absent: enable Realtime in the dashboard
    end;
  end loop;
end $$;