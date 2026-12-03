# Code Review — fix-batch-bugs

Commit: `dc2a3ef` — "fix: reduce data-loss window and fix batch row misplacing"  
Files changed: `src/App.jsx`, `src/components/BatchTraceability.jsx`, `src/components/SlurrySection.jsx`, `src/utils/useSharedDraft.js`

---

## Bug 1 — Process Job Card data loss on logout/session clear

### DEBOUNCE_MS ≤ 500 ms
`useSharedDraft.js` line 27: `const DEBOUNCE_MS = 400` — **pass**.

### syncNow() exposed and called on first date selection
`useSharedDraft.js` lines 407–409: `function syncNow() { if (syncRef.current) syncRef.current() }` is returned as `syncNow` and aliased as `flushNow` — **pass**.  
`SlurrySection.jsx` lines 464–473: a `useEffect` on `form.date` detects the empty→non-empty transition and calls `sharedDraft.syncNow()` — **pass**.

### beforeunload / sessionStorage flush
`SlurrySection.jsx` lines 507–518: a `beforeunload` handler (registered with no dependency array so it always captures fresh state) writes `{ date, data: sharedBlob }` to `sessionStorage` under `jsci_pending_draft_batch_job_card_<date>` — **pass**.  
`SlurrySection.jsx` lines 480–502: a mount-time `useEffect` scans `sessionStorage` for keys under that prefix and upserts each one to `operator_shared_draft` before removing them — **pass**.

### clearAllDraftsForUser not modified
`useDraft.js` is not in the diff. `clearAllDraftsForUser` (line 122) is unmodified and still removes only `draft:<userId>:*` keys — **pass**.

### localStorage backup preserved
`App.jsx` lines 144–148: comment explicitly states the per-user draft keys and `draft_uid` are intentionally kept. `clearAllDraftsForUser` is not called anywhere in `handleSignOut` — **pass**.

### Supabase written before localStorage is cleared on logout — BLOCKER

`App.jsx` lines 141–143:
```js
window.__jsciFlushDrafts.forEach(fn => { try { fn() } catch { /* non-fatal */ } })
```
Each `fn` calls `syncNow()`, which calls `syncRef.current()`. `syncRef.current` is an `async` function that makes two Supabase round-trips (a `SELECT` then an `INSERT`/`UPDATE`). The `forEach` does not `await` any returned promise; the flush call returns immediately and `handleSignOut` proceeds to `localStorage.removeItem('jsci_user')` and `supabase.auth.signOut({ scope: 'global' })`.

Additionally, if a 15-second poll or the debounce timeout is already in progress when logout fires, `syncRef.current` returns early at `if (inFlight.current) return` — the logout flush is then a no-op and the pending data is lost entirely.

Logout in this app is a React state change (`setUser(null)`), not a page navigation, so `beforeunload` does not fire and the `sessionStorage` safety net is bypassed.

**Consequence:** a user who taps "Sign out" while a form is in-progress loses any changes made in the last debounce window (up to 400 ms), or all changes since the last completed sync cycle if `inFlight` is true when logout fires.

**Correction:** Collect the promises returned by each flush function and `await` them before calling `signOut`:
```js
async function handleSignOut() {
  if (typeof window !== 'undefined' && Array.isArray(window.__jsciFlushDrafts)) {
    await Promise.allSettled(
      window.__jsciFlushDrafts.map(fn => { try { return fn() } catch { return Promise.resolve() } })
    )
  }
  // ... rest of sign-out unchanged
}
```
`syncRef.current` already returns a `Promise<void>` (it is `async`), so collecting the return value costs nothing and enforces ordering. The `inFlight` guard should also be relaxed or the flush should check `inFlight` and schedule a delayed retry before the session token expires; for now, awaiting the returned promise is the minimum fix.

---

## Bug 2 — Batch Traceability rows misplacing

### itemKey never returns null
`BatchTraceability.jsx` lines 601–603 (post-patch):
```js
return 'i:' + (r && r.id != null ? r.id : Math.random())
```
All three branches now return a string. `Math.random()` guarantees uniqueness for the null-id case — **pass**.

### idxByNo fallback does not re-assign rows owned by a different batch
`BatchTraceability.jsx` lines 453–461 (post-patch): before assigning `rowOfBatch[j] = i`, the code reads `refOf(prevRows[i])` (the row's `batch_ref`) and `String(b.id)` (the current batch's id). If both are non-empty and differ, the code returns without assigning — **pass**.

### No row with time entries overwritten by a new batch
The blank-starter-row fallback at lines 462–466 only triggers for a row that passes `!refOf(prevRows[last]) && !noOf(prevRows[last]) && !rowHasEntries(prevRows[last])`. Rows with any time entry are excluded by `!rowHasEntries(...)` — **pass**.

### Build passed
Commit message records: "Build: npm run build -- passed, 137 modules transformed, no errors" — **pass**.

---

## Verdict

**CHANGES_REQUESTED** — Bug 2 is fully resolved. Bug 1 has one blocker: the logout flush fires async Supabase writes without awaiting them, and is silently skipped when `inFlight` is true, so data written in the last sync window is not guaranteed to reach Supabase before the session is revoked.
