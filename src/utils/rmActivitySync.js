/**
 * rmActivitySync.js — RM Tab → Production Activity sync utilities
 * 
 * Provides:
 * 1. Tuple key generation: hash of (Date, Batch No., Material)
 * 2. localStorage functions: save/retrieve RM tab data per tuple
 * 3. Deduplication logic: check if tuple exists in Supabase
 */

import { DRAFT_VERSION } from './useDraft.js'

/**
 * Generate a unique key from (date, batchNo, material) tuple
 * Used for localStorage storage and Supabase row identification
 */
export function generateRmTupleKey(date, batchNo, material) {
  if (!date || !batchNo || !material) return null
  // Simple string concatenation with separators
  return `rm:${String(date).trim()}:${String(batchNo).trim()}:${String(material).trim()}`
}

/**
 * Save filled RM tab data to localStorage for a specific tuple
 * This persists data when user switches materials, so it's recoverable on switch-back
 */
export function saveRmTabData(userId, tupleKey, data) {
  if (!userId || !tupleKey || !data) return
  try {
    const storageKey = `draft:${userId}:qc:rm:data:${tupleKey}`
    const wrapper = { v: DRAFT_VERSION, d: data, savedAt: new Date().toISOString() }
    localStorage.setItem(storageKey, JSON.stringify(wrapper))
  } catch (e) {
    // Quota exceeded or private mode — silently ignore
  }
}

/**
 * Retrieve persisted RM tab data from localStorage for a specific tuple
 * Returns null if not found or if version mismatch
 */
export function getRmTabData(userId, tupleKey) {
  if (!userId || !tupleKey) return null
  try {
    const storageKey = `draft:${userId}:qc:rm:data:${tupleKey}`
    const raw = localStorage.getItem(storageKey)
    if (!raw) return null
    
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || parsed.v !== DRAFT_VERSION) {
      // Version mismatch — discard
      localStorage.removeItem(storageKey)
      return null
    }
    
    return parsed.d
  } catch (e) {
    return null
  }
}

/**
 * Clear persisted data for a specific tuple
 * Called when user explicitly clears, or on logout
 */
export function clearRmTabData(userId, tupleKey) {
  if (!userId || !tupleKey) return
  try {
    const storageKey = `draft:${userId}:qc:rm:data:${tupleKey}`
    localStorage.removeItem(storageKey)
  } catch (e) {
    // Silent
  }
}

/**
 * Clear all RM activity data for a user (on logout)
 */
export function clearAllRmTabDataForUser(userId) {
  if (!userId) return
  try {
    const prefix = `draft:${userId}:qc:rm:data:`
    const toRemove = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k && k.startsWith(prefix)) toRemove.push(k)
    }
    toRemove.forEach(k => localStorage.removeItem(k))
  } catch (e) {
    // Silent
  }
}

/**
 * Get all tuple keys stored for a user (for debugging or cleanup)
 */
export function getAllRmTupleKeysForUser(userId) {
  if (!userId) return []
  try {
    const prefix = `draft:${userId}:qc:rm:data:`
    const keys = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k && k.startsWith(prefix)) {
        const tupleKey = k.substring(prefix.length)
        keys.push(tupleKey)
      }
    }
    return keys
  } catch (e) {
    return []
  }
}
