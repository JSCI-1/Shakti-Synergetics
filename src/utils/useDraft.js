/**
 * useDraft — persist a form state as a draft in localStorage.
 *
 * Usage:
 *   const [form, setForm, clearDraft] = useDraft('draft:user1:qc:fg', emptyForm())
 *
 * - Restores the saved draft on mount (if one exists, is valid JSON, and matches DRAFT_VERSION).
 * - Auto-saves after every state change (debounced — 2 s for large drafts, 600 ms otherwise).
 * - All reads/writes are wrapped in try/catch; storage failures are silent.
 * - Drafts are stored as { v: DRAFT_VERSION, d: <state> }. Any draft without a matching
 *   version is discarded and the key is removed — prevents crashes from stale formats.
 * - Optional `transform` function lets callers strip heavyweight fields before the
 *   localStorage write (e.g. large accumulated sieve/moisture log arrays that are
 *   already persisted in Supabase and can be re-fetched on restore).
 *
 * @param {string}         key          localStorage key
 * @param {any|() => any}  initialValue Value or factory used when no draft exists
 * @param {object}         [opts]
 * @param {Function}       [opts.transform]  (state) => stateToStore  — applied before writing
 * @returns {[any, Function, Function]}  [state, setState, clearDraft]
 */

import { useState, useEffect, useRef, useCallback } from 'react'

// Bump this whenever the stored shape changes in a breaking way.
export const DRAFT_VERSION = 2

// FG draft key suffix — receives a longer debounce because it can grow large.
const FG_DRAFT_SUFFIX = ':qc:fg'
const DRAFT_DEBOUNCE_MS     = 600    // RM / IP / other small drafts
const FG_DRAFT_DEBOUNCE_MS  = 2000   // FG draft — larger payload, less frequent writes

// ── internal helpers ────────────────────────────────────────

function readDraft(key) {
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return undefined

    const parsed = JSON.parse(raw)

    // Support old unversioned drafts (plain object / array) — discard them.
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      localStorage.removeItem(key)
      return undefined
    }

    // Version check — discard drafts from older formats.
    if (parsed.v !== DRAFT_VERSION) {
      localStorage.removeItem(key)
      return undefined
    }

    return parsed.d
  } catch {
    // JSON.parse failed or localStorage unavailable
    try { localStorage.removeItem(key) } catch { /* silent */ }
    return undefined
  }
}

function writeDraft(key, value, transform) {
  try {
    const toStore = typeof transform === 'function' ? transform(value) : value
    localStorage.setItem(key, JSON.stringify({ v: DRAFT_VERSION, d: toStore }))
  } catch {
    // Quota exceeded or private mode — silently ignore
  }
}

function removeDraft(key) {
  try {
    localStorage.removeItem(key)
  } catch { /* silent */ }
}

function resolve(v) {
  return typeof v === 'function' ? v() : v
}

// ── main hook ───────────────────────────────────────────────

export function useDraft(key, initialValue, opts) {
  const transform = opts && opts.transform

  // Keep a stable ref to the factory/value so clearDraft always resets correctly
  const initRef = useRef(initialValue)

  const [state, setState] = useState(() => {
    const saved = readDraft(key)
    if (saved !== undefined) return saved
    return resolve(initRef.current)
  })

  // Re-load draft when key changes (e.g. user switches)
  const prevKeyRef = useRef(key)
  useEffect(() => {
    if (key === prevKeyRef.current) return
    prevKeyRef.current = key
    const saved = readDraft(key)
    setState(saved !== undefined ? saved : resolve(initRef.current))
  }, [key])

  // Keep keyRef current for the debounced writer
  const keyRef = useRef(key)
  useEffect(() => { keyRef.current = key }, [key])

  // Choose debounce duration based on key type.
  const debounceMs = key.endsWith(FG_DRAFT_SUFFIX) ? FG_DRAFT_DEBOUNCE_MS : DRAFT_DEBOUNCE_MS

  // Keep a stable ref to the transform so the effect dep array stays stable.
  const transformRef = useRef(transform)
  transformRef.current = transform

  // Debounced auto-save — fires after last state change.
  const timerRef = useRef(null)
  useEffect(() => {
    clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => {
      writeDraft(keyRef.current, state, transformRef.current)
    }, debounceMs)
    return () => clearTimeout(timerRef.current)
  }, [state, debounceMs])

  // clearDraft: remove from storage and reset to initial value
  const clearDraft = useCallback(() => {
    removeDraft(keyRef.current)
    setState(resolve(initRef.current))
  }, [])

  return [state, setState, clearDraft]
}

// ── utilities ───────────────────────────────────────────────

/**
 * clearAllDraftsForUser(userId)
 * Called on logout — removes every draft key belonging to this user.
 */
export function clearAllDraftsForUser(userId) {
  try {
    const prefix = `draft:${userId}:`
    const toRemove = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k && k.startsWith(prefix)) toRemove.push(k)
    }
    toRemove.forEach(k => localStorage.removeItem(k))
  } catch { /* silent */ }
}

/**
 * clearDraftKey(key) — remove a single draft key directly.
 */
export function clearDraftKey(key) {
  removeDraft(key)
}

/**
 * useUserId()
 * Returns the current logged-in user's ID from localStorage.
 * Falls back to 'guest' if not set.
 */
export function useUserId() {
  try {
    return localStorage.getItem('draft_uid') || 'guest'
  } catch {
    return 'guest'
  }
}
