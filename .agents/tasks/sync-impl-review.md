# One-way Supabase → Google Sheets sync — implementation review

The change adds a durable, field-level outbox (`sheets_sync_outbox`) populated by three observe-only `AFTER` triggers, two Deno Edge Functions that serve and acknowledge batches over a shared secret, and a Google Apps Script worker that pulls, routes by `record_kind`+`event_type`, upserts current records / appends history, and acks. All eight artifacts are present and local-uncommitted (confirmed via `git status`: the four `sheets-sync` / migration / `google_sheets` paths and `GOOGLE_SHEETS_SETUP_GUIDE.md` are untracked; no `src/**` change belongs to this feature). I judged SQL, Edge Functions, and Apps Script by static consistency against the final design (`gsheets-design.md` §15/§16/§17) and the field map — none can be executed here, matching the plan's Verification §A.

Watch for: **confirmed** — the save-can-never-be-rolled-back invariant holds (all three trigger functions wrap the body in `begin … exception when others then raise warning … end` and reach an unconditional `return NEW;` on both the normal and exception path). **confirmed** — the global constraints are honored (no commit/push/branch; data-table schema and RLS untouched; no `qc_activity_draft` trigger; no frontend change). **possible (non-blocking)** — the Apps Script QC snapshot derives its column header per-row from `Object.keys(vals).sort()`, so QC saves with differing populated keys can land measurement values under shifting columns; `ensureHeader_` + width-padding keep it lossless but column alignment across heterogeneous rows is best-effort.

**Verdict**: APPROVED

---

## High-level view

The outbox migration (021) matches design §2.1 exactly: every column is present with the specified types, the three indexes exist (`unique(event_id)`, `(status,id)`, and the `(source_table,source_pk,field_path,change_class)` carry-forward lookup), RLS is enabled with zero anon/authenticated policies, and the table is created with `create table if not exists` and never dropped. The coder also lifted the FIFO claim into a `SECURITY DEFINER` SQL function `sheets_sync_claim_batch` with a pinned `search_path` and `for update skip locked` — a cleaner realization of the design's "single `update … returning`" than inlining PostgREST calls, and the pull function invokes it via `rpc()`.

The trigger migration (022) satisfies the critical guarantee on all three functions: `security definer`, `set search_path = public, pg_temp`, inner exception wrapper, and unconditional `return NEW;` reached on both paths. `event_id` hashes carry no `now()` (field_change keys on `source_table|source_pk|field_path|change_class|old|new|epoch(record_ts)`; snapshot is `md5(source_table|source_pk|'snapshot')`), every insert uses `on conflict (event_id) do nothing`, `source_pk` is always `NEW.id::text`, and the three triggers fire on exactly the writes the design names (`dryer_hourly_draft` INSERT+UPDATE, `dryer_logs` INSERT, `quality_control_records` INSERT). Every referenced column exists in 021 or in the real source shapes (verified `dryer_hourly_draft.updated_at`/`hour` in migration 018, `dryer_logs` columns in §1.1). No data-table schema or RLS is touched.

Both Edge Functions reuse the `sms-hook` structure (`env()` trimmer, `Deno.serve`, service-role `createClient`) but return conventional 200/401/500, constant-time compare `x-sheets-sync-secret`, fail closed when config is missing, and never log the secret value. Pull clamps `?limit=` to 1..500 (default 100) and delegates the atomic claim to the RPC. Ack validates `event_id`s as non-empty strings, maps `done`→`status='done',synced_at=now()`, and `failed`→`retry_count+1`, `last_error` sliced to 1000 chars, with the exact `<5 → pending, ≥5 → failed` transition read per-row.

Code.gs routes solely on `record_kind`+`event_type` (never `routing_label`), covers all 8 combinations to concrete spreadsheet+tab, upserts current records by the design §5.2 business keys (FG `(date,dryer,batch_no,grade)`; RM/IP `(date,tested_by)`; dryer `(date,dryer_type)`; wholly-empty tuple → `source_pk` fallback), expands `payload.hours[]` into 24 `(date,dryer_type,hour)` rows, dedups via a hidden `_SyncState` sheet, wraps each row in try/catch into the ack `failed[]`, fails closed on any missing Script Property, and hardcodes no secret. The manifest is valid V8 JSON with spreadsheets + external-request scopes (plus `script.scriptapp` for the trigger install). README and the setup guide carry the manual-vs-CLI split (021 then 022 by hand, functions via CLI, Apps Script as Web App), placeholders only, the embedded field map, and an accurate "Kiro did automatically vs you must do manually" split that claims no manual step was performed. V1 scope holds: RM/IP infra is built but dormant (no client finalize path added), `qc_activity_draft` is not synced, and no Pass/Fail or OMRI status is recomputed in Apps Script.

---

<details>
<summary>Issues (1)</summary>

1. **QC snapshot column order is per-row derived (LOW, non-blocking)** — `writeQcSnapshot_` builds its header from `Object.keys(vals).sort()` on each snapshot, so two FG saves with different populated `values` keys can map the same measurement under different columns; `ensureHeader_` grows the header and `upsertByKey_` pads to width so nothing is lost, but alignment across heterogeneous rows is best-effort. If strict column alignment is wanted later, drive QC headers from the fixed per-kind allow-list (as the Dryer writers already do with `DRYER_META_KEYS`/`DRYER_HOURLY_KEYS`). Not required for v1 correctness.

</details>

<details>
<summary>Details</summary>

### Save-never-blocked invariant (confirmed)

Each of `tg_sheets_sync_dryer_hourly_draft`, `tg_sheets_sync_dryer_logs`, and `tg_sheets_sync_quality_control_records` is `language plpgsql / security definer / set search_path = public, pg_temp`, wraps its whole body in `begin … exception when others then raise warning 'sheets_sync trigger %: %', TG_TABLE_NAME, sqlerrm; end`, and reaches `return NEW;` after that block — so the exception path and the normal path both return NEW, and an AFTER trigger can never fall through to re-raise. The QC function's early `return NEW;` on an unknown `tab` is also a return-NEW path, so no branch leaves the function without returning NEW. This is the single most important guarantee and it is implemented on every function.

### event_id determinism (confirmed)

field_change `event_id` is `md5(TG_TABLE_NAME || '|' || v_source_pk || '|' || v_field_path || '|' || v_class || '|' || coalesce(v_old,'∅') || '|' || coalesce(v_new,'∅') || '|' || extract(epoch from v_record_ts)::text)` — the record_ts component is the base row's monotonic `updated_at`/`created_at`, not `now()`, and neither `field_entry_ts` nor `field_update_ts` participates. Snapshot `event_id` is `md5(TG_TABLE_NAME || '|' || v_source_pk || '|' || 'snapshot')`. Both match design §4 after the §15 HIGH #2 / §16 fixes. Every insert closes with `on conflict (event_id) do nothing`.

### Allow-lists and diff mechanics (confirmed)

The Dryer allow-list (17 keys, excluding `timestamp` and `saved`) and the three QC allow-lists (`qc_fg` 32 keys, `qc_rm` 17, `qc_ip` 5 incl. `ip_mill_rows` as a whole value) are the design §3.2.0 lists verbatim. Both the Dryer UPDATE path (diffing `OLD.values` vs `NEW.values`) and the QC path (diffing against the NULL-safe previous-same-identity row via the `coalesce(... '')` tuple with `q.id <> NEW.id`) use the single `nullif(trim(...),'')` predicate and the entry/update classification from the design. Meta/identity keys are never iterated for field_change; they still flow into the snapshot payload. The QC carry-forward keyed on `source_pk = NEW.id::text` is expected to yield NULL `field_entry_ts` on updates (design §17 NIT#4) — correct, not a defect.

### Outbox table and claim function (confirmed)

021 declares all 22 columns of §2.1 with the right types and defaults, the unique `event_id` index, the `(status,id)` FIFO index, and the `(source_table,source_pk,field_path,change_class)` carry-forward index — all `if not exists`. RLS is enabled with no policy. `sheets_sync_claim_batch(p_limit int)` clamps with `greatest(1, least(500, coalesce(p_limit,100)))`, selects claimable rows (`pending` or stale `in_progress` older than 10 min), `order by id`, `for update skip locked`, flips them to `in_progress`+`locked_at=now()`, and returns them — a correct single-statement FIFO claim that cannot double-serve. It is `security definer` with the pinned search_path, same posture as the triggers.

### Edge Functions (confirmed)

Pull and ack share the `env()` trimmer, `Deno.serve`, service-role `createClient`, a constant-time `timingSafeEqual`, and a fail-closed 500 when `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY`/`SHEETS_SYNC_SECRET` are absent. Auth mismatch → 401. No `console.error` includes the secret value (they log booleans `hasSharedSecret` and generic messages). Pull parses `?limit=` to an int clamped 1..500 (default 100 on absent/invalid) and calls the claim RPC. Ack validates and filters `done`/`failed`, rejects non-array `done`/`failed` with 400, maps done→`status='done',synced_at`, and for each failed row reads `retry_count`, computes `nextRetry = retry_count+1`, `nextStatus = nextRetry < 5 ? 'pending' : 'failed'`, truncates `last_error` to 1000 chars, and ignores unknown ids. This matches §10.1 exactly.

### Apps Script routing, upsert, dedup, fail-closed (confirmed)

`routeAndWrite_` branches only on `record_kind` and `event_type`; `routing_label` is never read. All 8 combinations map to a concrete spreadsheet+tab via `TAB`, and an unroutable pair throws (collected into `failed[]`, never fatal). `upsertByKey_` requires an exact match of the first `keyLen` cells to overwrite, else appends; a wholly-empty key falls back to `source_pk` (written by `buildKeyedValues_` for dryer; QC passes the FG/RM-IP tuple). The dryer snapshot writes one `(date,dryer_type)` current row and expands `payload.hours[]` into `(date,dryer_type,hour)` rows. `_SyncState` (hidden sheet in the Dryer book) is loaded once per tick and recorded after each successful write; an already-processed `event_id` is acked `done` without rewriting. `getConfig_` throws on any missing of the five Script Properties and `syncTick` catches it, logs, and returns before any write — fail-closed with no partial writes. No secret is hardcoded; the shared secret is read from Script Properties and sent as the header.

### Save-handler trace holds (confirmed against design/inspection)

The triggers observe exactly the writes traced in plan §C: `dryer_hourly_draft` upsert from `saveRow` (field_change history), `dryer_logs` insert from `handleSubmit` (one snapshot; `chamber_dp/mr` already hold the UI `ifbd_dp/mr` values, honored by reading DB column names), and `quality_control_records` insert from FG `handlePrint` (field_change vs previous identity + one snapshot). All are `AFTER` + `SECURITY DEFINER` + exception-wrapped, so payloads, finalize/draft semantics, and the UI are unchanged. No trigger exists on `qc_activity_draft`.

### Docs (confirmed)

README and `GOOGLE_SHEETS_SETUP_GUIDE.md` state 021-before-022 by hand in the SQL Editor, Edge Functions via CLI, Apps Script pasted/clasp-pushed and deployed as a Web App — no object applied two ways. Both use placeholders only (no real secret/ID values). The setup guide embeds the full field-mapping table and an accurate automatic-vs-manual split that explicitly states none of the manual steps were performed.

### Build/lint evidence

Per plan §A, this project has no `lint` npm script and the authoritative frontend gate is `npm run build`; because none of the eight files live under `src/**`, the build cannot regress and is not re-run here (re-running what the coder ran yields no new information). `git status` confirms no `src/**` file was touched by this feature. I did not independently execute SQL, Deno, or Apps Script — none is runnable in this environment, matching the design's static-only verification contract.

</details>

---

<details>
<summary>File map</summary>

- `supabase/migrations/021_sheets_sync_outbox.sql` — outbox table (§2.1 columns), 3 indexes, RLS no-policy, `sheets_sync_claim_batch` FIFO claim function.
- `supabase/migrations/022_sheets_sync_triggers.sql` — three `SECURITY DEFINER` observe-only trigger functions + their AFTER triggers.
- `supabase/functions/sheets-sync-pull/index.ts` — shared-secret pull, limit clamp, atomic claim via RPC.
- `supabase/functions/sheets-sync-ack/index.ts` — done/failed ack, retry transition, last_error truncation.
- `supabase/google_sheets/apps-script/Code.gs` — pull → route → upsert/append → ack, `_SyncState` dedup, fail-closed config.
- `supabase/google_sheets/apps-script/appsscript.json` — V8 manifest, spreadsheets + external-request + scriptapp scopes.
- `supabase/google_sheets/README.md` — deploy checklist, manual-vs-CLI split, secret/property template.
- `GOOGLE_SHEETS_SETUP_GUIDE.md` — beginner walkthrough, embedded field map, automatic-vs-manual split.

Full diff: `git status` (all eight are untracked/local-uncommitted) + `git diff` for context.

</details>
