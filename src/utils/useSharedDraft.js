/**
 * useSharedDraft — share an in-progress form between operators via Supabase.
 *
 * Table: operator_shared_draft (migration 058), one JSON blob per (section, date).
 *
 * Every sync cycle (debounced after local edits, every 15 s, and when the tab
 * becomes visible) does:
 *   1. read the shared blob
 *   2. 3-way merge  base (last agreed) / local (this browser) / remote
 *        - a value THIS operator changed since the last sync wins
 *        - otherwise the other operator's value is taken
 *   3. apply the merged result to local state, and upsert it if it differs
 *      from what is stored
 * When the shared row disappears (someone saved the permanent record, which
 * deletes it) after this browser had seen it, `onRemoteCleared` resets the form
 * so the same card is not saved twice.
 *
 * Keys 'id' and 'expanded' are local-owned: never synced, never compared.
 */

import { useEffect, useRef, useState } from 'react'
import { supabase, supabaseReady } from '../supabaseClient'

const TABLE = 'operator_shared_draft'
const POLL_MS = 15000
const DEBOUNCE_MS = 400
const SUPPRESS_MS = 8000
const LOCAL_KEYS = new Set(['id', 'expanded'])

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const isBlank = v => v === undefined || v === null || v === '' || v === false

/** Canonical string: sorted keys, local-owned keys omitted. */
export function canon(v) {
  return JSON.stringify(v, (k, val) => {
    if (LOCAL_KEYS.has(k)) return undefined
    if (isObj(val)) {
      const out = {}
      Object.keys(val).sort().forEach(key => { out[key] = val[key] })
      return out
    }
    return val
  })
}

const same = (a, b) => canon(a) === canon(b)

function mergeLeaf(base, local, remote) {
  if (same(local, remote)) return local
  // First sync for this date (no agreed base yet): what is already shared
  // wins, so stale values left in this browser never hide what the other
  // operators entered. Local only fills fields the shared copy has empty.
  if (base === undefined) return isBlank(remote) ? local : remote
  return same(local, base) ? remote : local
}

/**
 * Stable key for every item of `arr` (via keyFn), or null when any item has no
 * key. A repeated key gets an occurrence suffix so keys are always unique.
 */
function keysOf(arr, keyFn) {
  const seen = new Map()
  const out = []
  for (const item of arr) {
    const k = isObj(item) ? keyFn(item) : null
    if (k === null || k === undefined || k === '') return null
    const n = (seen.get(k) || 0) + 1
    seen.set(k, n)
    out.push(n === 1 ? String(k) : `${k}#${n}`)
  }
  return out
}

/**
 * Merge two arrays of objects by item KEY instead of by position, so a row
 * added / removed / moved in one browser can never shift the other rows onto
 * the wrong entries. Returns undefined when the arrays cannot be keyed (the
 * caller then falls back to the positional merge).
 */
function mergeKeyed(base, local, remote, keyFn) {
  const lk = keysOf(local, keyFn)
  const rk = keysOf(remote, keyFn)
  if (!lk || !rk) return undefined
  const bk = Array.isArray(base) ? keysOf(base, keyFn) : null
  const lm = new Map(lk.map((k, i) => [k, local[i]]))
  const rm = new Map(rk.map((k, i) => [k, remote[i]]))
  const bm = new Map(bk ? bk.map((k, i) => [k, base[i]]) : [])

  // Order: the shared order; items only this browser has go right after the
  // item that precedes them locally.
  const order = rk.slice()
  const inOrder = new Set(order)
  let prev = null
  lk.forEach(k => {
    if (!inOrder.has(k)) {
      order.splice(prev === null ? 0 : order.indexOf(prev) + 1, 0, k)
      inOrder.add(k)
    }
    prev = k
  })

  const out = []
  order.forEach(k => {
    const inL = lm.has(k), inR = rm.has(k), inB = bm.has(k)
    if (inL && inR) { out.push(merge3(bm.get(k), lm.get(k), rm.get(k), keyFn)); return }
    if (inL) {
      // Only here. Gone from the shared copy = removed by someone else, but
      // only honour that when this browser did not touch it since the last sync.
      if (inB && same(lm.get(k), bm.get(k))) return
      out.push(lm.get(k)); return
    }
    if (inB && same(rm.get(k), bm.get(k))) return   // removed here, untouched there
    out.push(rm.get(k))
  })
  return out
}

/**
 * 3-way merge of JSON values. Arrays are matched by index, unless `keyFn`
 * (item → stable key | null) is given and every item has a key: then by key.
 */
export function merge3(base, local, remote, keyFn) {
  if (isObj(local) && isObj(remote)) {
    const b = isObj(base) ? base : {}
    const out = {}
    new Set([...Object.keys(local), ...Object.keys(remote)]).forEach(k => {
      const v = LOCAL_KEYS.has(k)
        ? (local[k] !== undefined ? local[k] : remote[k])
        : merge3(b[k], local[k], remote[k], keyFn)
      if (v !== undefined) out[k] = v
    })
    return out
  }
  if (Array.isArray(local) && Array.isArray(remote)) {
    if (keyFn) {
      const keyed = mergeKeyed(base, local, remote, keyFn)
      if (keyed) return keyed
    }
    const b = Array.isArray(base) ? base : null
    let n = Math.max(local.length, remote.length)
    if (b) {
      const lc = local.length !== b.length
      const rc = remote.length !== b.length
      if (lc && !rc) n = local.length
      else if (rc && !lc) n = remote.length
    }
    const out = []
    for (let i = 0; i < n; i++) {
      const v = merge3(b ? b[i] : undefined, local[i], remote[i], keyFn)
      if (v !== undefined) out.push(v)
    }
    return out
  }
  return mergeLeaf(base, local, remote)
}

/** True when the logged-in profile (localStorage 'jsci_user') is an admin. */
export function isAdminUser() {
  try {
    return JSON.parse(localStorage.getItem('jsci_user') || '{}')?.role === 'admin'
  } catch {
    return false
  }
}

/** Latest saved row of `table` for `column = date` (null when none / on error). */
export async function fetchLatestSaved(table, column, date) {
  if (!supabaseReady || !supabase || !date) return null
  try {
    const res = await supabase
      .from(table)
      .select('*')
      .eq(column, date)
      .order('created_at', { ascending: false })
      .limit(1)
    if (res.error || !res.data || res.data.length === 0) return null
    return res.data[0]
  } catch {
    return null
  }
}

/** Delete the shared working draft (call after the permanent record is saved). */
export async function deleteSharedDraft(section, date) {
  if (!supabaseReady || !supabase || !date) return
  try {
    const res = await supabase.from(TABLE).delete().eq('section', section).eq('log_date', date)
    if (res.error) console.warn('shared draft delete failed:', res.error.message)
  } catch { /* non-fatal */ }
}

/**
 * @param {object}   o
 * @param {string}   o.section         'batch_job_card' | 'slurry_mills' | 'slurry_motor'
 * @param {string}   o.date            yyyy-mm-dd (nothing syncs while empty)
 * @param {object}   o.blob            current local blob (plain JSON)
 * @param {Function} o.hasData         (blob) => bool — skip first upload while empty
 * @param {Function} o.apply           (mergedBlob) => void — write merged blob to local state
 * @param {boolean}  [o.loadSavedForAll] when true, the saved record of a date with no live
 *                                       draft is shown to every user (not only admins) —
 *                                       used for view-only past dates
 * @param {Function} o.onRemoteCleared () => void — shared row was deleted by someone else
 * @param {Function} [o.itemKey]       (item) => stable key | null — when given, arrays of
 *                                       objects are merged by this key, not by position
 * @param {Function} [o.normalize]     (blob) => blob — applied to every merged blob (e.g. sort rows)
 * @param {Function} [o.confirmRemoteCleared] async (date) => bool — called when the shared
 *                                       row has vanished; return true only when the permanent
 *                                       record really exists. When false, the local data is
 *                                       kept and re-shared instead of being wiped.
 * @returns {{ suppress: Function }}   suppress() — call right before a permanent save
 */
export function useSharedDraft({ section, date, blob, hasData, apply, onRemoteCleared, loadSaved, onDateSwitch, loadSavedForAll = false, itemKey, confirmRemoteCleared, normalize }) {
  const latest = useRef({})
  latest.current = { blob, hasData, apply, onRemoteCleared, loadSaved, onDateSwitch, loadSavedForAll, itemKey, confirmRemoteCleared, normalize }
  const lastDate = useRef(date)

  const base = useRef(undefined)         // last agreed blob
  const seenRemote = useRef(false)
  const savedTried = useRef(false)       // looked up the saved record for this date
  const savedPending = useRef(false)     // saved record just applied; take baseline next sync
  const savedBaseline = useRef(null)     // canon() of the form as loaded from the saved record
  const inFlight = useRef(false)
  const suppressUntil = useRef(0)
  const syncRef = useRef(null)
  // Shown on screen: when this browser last synced OK, or the last error.
  const [syncInfo, setSyncInfo] = useState({ at: null, error: '' })

  const dateRef = useRef(date)           // the date currently on screen
  dateRef.current = date
  const conflicts = useRef(0)            // consecutive lost write races

  /**
   * Write the shared blob WITHOUT overwriting a newer version.
   * rowUpdatedAt === undefined → no row yet: INSERT (unique key makes a race fail).
   * otherwise → UPDATE only while updated_at is still what we read.
   * Returns { status: 'ok' | 'conflict' | 'error', message }.
   * After 5 lost races in a row (e.g. a timestamp-format mismatch) it falls
   * back to a plain upsert so syncing can never stall for good.
   */
  async function writeShared(data, rowUpdatedAt) {
    const stamp = new Date()
    if (rowUpdatedAt && new Date(rowUpdatedAt).getTime() === stamp.getTime()) stamp.setTime(stamp.getTime() + 1)
    const nowIso = stamp.toISOString()
    if (conflicts.current >= 5) {
      conflicts.current = 0
      const up = await supabase.from(TABLE).upsert(
        { section, log_date: date, data, updated_at: nowIso },
        { onConflict: 'section,log_date' }
      )
      return up.error ? { status: 'error', message: up.error.message } : { status: 'ok' }
    }
    if (rowUpdatedAt === undefined) {
      const ins = await supabase.from(TABLE).insert({ section, log_date: date, data, updated_at: nowIso })
      if (!ins.error) return { status: 'ok' }
      if (ins.error.code === '23505') { conflicts.current += 1; return { status: 'conflict' } }
      return { status: 'error', message: ins.error.message }
    }
    let q = supabase.from(TABLE).update({ data, updated_at: nowIso })
      .eq('section', section).eq('log_date', date)
    q = rowUpdatedAt === null ? q.is('updated_at', null) : q.eq('updated_at', rowUpdatedAt)
    const up = await q.select('id')
    if (up.error) return { status: 'error', message: up.error.message }
    if (!up.data || up.data.length === 0) { conflicts.current += 1; return { status: 'conflict' } }
    return { status: 'ok' }
  }

  syncRef.current = async () => {
    if (!supabaseReady || !supabase || !date) return
    if (Date.now() < suppressUntil.current) return
    if (inFlight.current) return
    inFlight.current = true
    // Admins are view-only: they read the shared draft but never write to it.
    const adminMode = isAdminUser()
    let retrySoon = false
    try {
      const res = await supabase
        .from(TABLE)
        .select('data, updated_at')
        .eq('section', section)
        .eq('log_date', date)
        .maybeSingle()
      if (res.error) { setSyncInfo({ at: null, error: res.error.message }); return }
      setSyncInfo({ at: new Date(), error: '' })
      if (Date.now() < suppressUntil.current) return
      if (dateRef.current !== date) return   // date changed while reading

      const { blob: local, hasData: has, apply: doApply, onRemoteCleared: cleared } = latest.current
      const remote = res.data && isObj(res.data.data) && Object.keys(res.data.data).length > 0
        ? res.data.data
        : null

      if (!remote) {
        if (seenRemote.current) {
          seenRemote.current = false
          base.current = undefined
          // The shared row vanished. That is only a real "saved by someone
          // else" when the permanent record exists; if the caller cannot
          // confirm it, keep this browser's data and share it again below.
          const { confirmRemoteCleared: confirmCleared } = latest.current
          let reallySaved = true
          if (confirmCleared) {
            try { reallySaved = await confirmCleared(date) } catch { reallySaved = false }
          }
          if (dateRef.current !== date) return
          if (reallySaved) {
            // Someone saved the permanent record — drop our stale copy.
            cleared()
            return
          }
          // fall through → re-upload what this browser holds
        }
        // Nothing shared for this date. If the form is empty, show the SAVED
        // record for that date instead (e.g. admin picks a past date).
        if (savedPending.current) {
          // The saved record has been applied; remember how the form looks so
          // it is not re-uploaded as a "draft". Only later edits are shared.
          savedPending.current = false
          savedBaseline.current = canon(local)
          return
        }
        if (!has(local) && !savedTried.current && latest.current.loadSaved
            && (isAdminUser() || latest.current.loadSavedForAll)) {
          savedTried.current = true
          const saved = await latest.current.loadSaved(date)
          if (saved) {
            base.current = saved
            savedPending.current = true
            doApply(saved)
            return
          }
        }
        if (!has(local)) return
        if (savedBaseline.current !== null && canon(local) === savedBaseline.current) return
        // Admins never write to the shared draft — view only.
        if (adminMode) return
        // A row may exist with an empty blob (update it); otherwise insert.
        const w = await writeShared(local, res.data ? (res.data.updated_at ?? null) : undefined)
        if (w.status === 'ok') { seenRemote.current = true; base.current = local; conflicts.current = 0 }
        else if (w.status === 'conflict') retrySoon = true   // someone wrote first: read + merge again
        else setSyncInfo({ at: null, error: w.message })
        return
      }

      seenRemote.current = true
      let merged = merge3(base.current, local, remote, latest.current.itemKey)
      // Optional caller clean-up (e.g. keep rows in batch-number order). Applied
      // BEFORE comparing, so a wrongly ordered shared copy is also repaired.
      if (latest.current.normalize) merged = latest.current.normalize(merged)
      if (!same(merged, local)) doApply(merged)
      if (same(merged, remote)) { base.current = merged; conflicts.current = 0; return }
      // Admins never write back — they just apply what they read.
      if (adminMode) { base.current = remote; return }
      const w2 = await writeShared(merged, res.data.updated_at ?? null)
      if (w2.status === 'ok') { base.current = merged; conflicts.current = 0 }
      else {
        // Someone else wrote in between (or the write failed). Do NOT claim
        // `merged` as agreed: what we agreed on is what we READ, so the next
        // cycle keeps this browser's edits and also takes the newer remote ones.
        base.current = remote
        if (w2.status === 'conflict') retrySoon = true
        else setSyncInfo({ at: null, error: w2.message })
      }
    } catch (e) {
      /* non-fatal — local draft still holds the data */
      setSyncInfo({ at: null, error: (e && e.message) || 'Sync failed' })
    } finally {
      inFlight.current = false
      if (retrySoon) setTimeout(() => syncRef.current && syncRef.current(), 250)
    }
  }

  // New section/date → forget sync state, sync now, then poll.
  useEffect(() => {
    base.current = undefined
    seenRemote.current = false
    savedTried.current = false
    savedPending.current = false
    savedBaseline.current = null

    // Switching from one date to ANOTHER date: what is on screen belongs to
    // the previous date (it is still kept in that date's shared draft), so
    // empty the form first — otherwise it would be copied onto the new date
    // and could hide what the operators entered there. Picking the date for
    // the first time (previous date empty) keeps what was typed and shares it.
    const prev = lastDate.current
    lastDate.current = date
    const switched = !!(prev && date && prev !== date && latest.current.onDateSwitch)
    if (switched) latest.current.onDateSwitch()

    if (!supabaseReady || !supabase || !date) return undefined
    // After a switch, wait for the emptied form to render before syncing.
    const first = setTimeout(() => syncRef.current(), switched ? 300 : 0)
    const id = setInterval(() => syncRef.current(), POLL_MS)
    const onVisible = () => { if (document.visibilityState === 'visible') syncRef.current() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearTimeout(first)
      clearInterval(id)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [section, date])

  // Local edit → debounced sync (pushes our change, pulls theirs).
  const blobKey = canon(blob)
  useEffect(() => {
    if (!supabaseReady || !supabase || !date) return undefined
    const t = setTimeout(() => syncRef.current(), DEBOUNCE_MS)
    return () => clearTimeout(t)
  }, [blobKey, date])

  // syncNow: immediately trigger a sync cycle (bypasses debounce).
  // flushNow: same as syncNow, exposed for the logout handler.
  function syncNow() {
    if (syncRef.current) syncRef.current()
  }

  // Keep window.__jsciFlushDrafts pointing at the latest flush function so the
  // logout handler (App.jsx / Header) can call it without importing the hook.
  if (typeof window !== 'undefined') {
    if (!window.__jsciFlushDrafts) window.__jsciFlushDrafts = []
    // Replace any entry for this section so we never accumulate duplicates.
    window.__jsciFlushDrafts = window.__jsciFlushDrafts.filter(f => f._section !== section)
    const fn = () => syncNow()
    fn._section = section
    window.__jsciFlushDrafts.push(fn)
  }

  return {
    syncInfo,   // { at: Date|null, error: string } — for an on-screen status line
    syncNow,    // () => void — trigger a sync immediately
    flushNow: syncNow,  // alias used by logout handler
    suppress() {
      suppressUntil.current = Date.now() + SUPPRESS_MS
      seenRemote.current = false
      base.current = undefined
    },
  }
}
