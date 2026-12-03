# QC FG Grade Tabs — Historical Backfill Proposal (NOT executed)

Forward-only routing is live in `Code.gs`. This proposal describes how to OPTIONALLY copy
existing historical Finished Goods records into the new grade tabs **if and when separately
approved**. It is not executed now, and running it is gated on your explicit go-ahead.

## Principle
Never delete or rewrite the original `Finished Goods` tab or any Supabase record. Backfill
is purely a *replay* of existing FG events through the now-grade-aware writers, which route
each event to its grade tab by the same `_fg_key`. Because routing and dedup are unchanged,
replay is idempotent: a batch that already exists in its grade tab is updated in place, not
duplicated.

## Preconditions
- Forward-only routing validated on a test copy (see final report manual steps).
- Backfill performed on the TEST COPY first, verified, then (separately approved) production.

## Procedure (test copy first)
1. Ensure grade tabs exist: run `initQcTabs` (idempotent).
2. Turn on replay in the Apps Script project: the existing `rebuildFinishedGoodsTab()` sets
   `REPLAY_FORCE_WRITE=1`, but for a grade-tab backfill you do NOT want to archive/clear the
   original tab. Instead set the property directly:
   `PropertiesService.getScriptProperties().setProperty('REPLAY_FORCE_WRITE','1')`.
3. Re-queue FG events with the EXISTING function (no new SQL): in Supabase SQL editor run
   `select sheets_sync_requeue_qc_fg();` (migration 027). This flips only FG outbox rows back
   to `pending`; Dryer/RM/IP are untouched.
4. The sync tick replays each FG snapshot/sieve/moisture event; the grade-aware writers route
   each to its grade tab, matched by `_fg_key` (no duplicate rows).
5. Verify every historical batch appears in the correct grade tab with preserved values,
   results, timestamps, and edit history; the original `Finished Goods` tab is unchanged.
6. Run `clearReplayFlag()` to restore strict dedup.

## Safety / rollback
- Replay is overwrite-by-key, so re-running is safe (no duplicates).
- To abort mid-backfill: run `clearReplayFlag()`; forward-only resumes.
- Original tab and all Supabase records are never modified by this procedure.
- Do NOT use any `reset*`/`resetQcTabsClean`/`resetFinishedGoodsTabClean` helper — those are
  destructive to sheet tabs and are out of scope.

## Explicitly NOT part of forward-only work
This backfill is optional and separate. The shipped change routes only NEW/updated events;
historical rows stay in the original `Finished Goods` tab until (and unless) this proposal is
approved and run.
