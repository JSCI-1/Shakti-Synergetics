/**
 * Simple localStorage for RM tab data persistence
 * Stores data per (material, date, batch) combination
 */

const STORAGE_KEY_PREFIX = 'rm_data:'

/**
 * Generate a unique key for RM data
 * Key: material_datestring_batchno
 */
function generateRmKey(material, date, batchNo) {
  if (!material || !date || !batchNo) return null
  return `${STORAGE_KEY_PREFIX}${String(material).trim()}_${String(date).trim()}_${String(batchNo).trim()}`
}

/**
 * Save RM parameter values to localStorage
 * @param {string} material - Material ID (e.g., 'ligno', 'sulphurPowder')
 * @param {string} date - Date string (e.g., '2026-12-08')
 * @param {string} batchNo - Batch number (e.g., '123')
 * @param {object} paramValues - { param_id: value, ... }
 */
export function saveRmData(material, date, batchNo, paramValues) {
  const key = generateRmKey(material, date, batchNo)
  if (!key) {
    console.log('[RM Storage] SKIPPED - could not generate key')
    return
  }
  
  try {
    const data = {
      material,
      date,
      batchNo,
      values: paramValues || {},
      savedAt: new Date().toISOString(),
    }
    localStorage.setItem(key, JSON.stringify(data))
    console.log('[RM Storage] ✅ SAVED:', key, 'with', Object.keys(paramValues || {}).length, 'values')
  } catch (e) {
    console.error('[RM Storage] SAVE FAILED:', e.message, e)
  }
}

/**
 * Load RM parameter values from localStorage
 * @returns {object|null} { values: { param_id: value, ... }, ... } or null
 */
export function loadRmData(material, date, batchNo) {
  const key = generateRmKey(material, date, batchNo)
  if (!key) return null
  
  try {
    const raw = localStorage.getItem(key)
    if (!raw) {
      console.log('[RM Storage] Not found:', key)
      return null
    }
    const data = JSON.parse(raw)
    console.log('[RM Storage] Loaded:', key, 'values keys:', Object.keys(data.values || {}).length)
    return data
  } catch (e) {
    console.warn('[RM Storage] Load failed:', e.message)
    return null
  }
}

/**
 * Clear RM data for a specific combination
 */
export function clearRmData(material, date, batchNo) {
  const key = generateRmKey(material, date, batchNo)
  if (!key) return
  
  try {
    localStorage.removeItem(key)
    console.log('[RM Storage] Cleared:', key)
  } catch (e) {
    console.warn('[RM Storage] Clear failed:', e.message)
  }
}

/**
 * Clear ALL RM data from localStorage
 */
export function clearAllRmData() {
  try {
    const keysToRemove = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k && k.startsWith(STORAGE_KEY_PREFIX)) {
        keysToRemove.push(k)
      }
    }
    keysToRemove.forEach(k => localStorage.removeItem(k))
    console.log('[RM Storage] Cleared all, removed:', keysToRemove.length, 'keys')
  } catch (e) {
    console.warn('[RM Storage] Clear all failed:', e.message)
  }
}
