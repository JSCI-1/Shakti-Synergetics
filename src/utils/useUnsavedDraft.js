/**
 * useUnsavedDraft.js
 * 
 * Custom hook to sync form data to database-backed unsaved_drafts table.
 * Provides automatic backup and recovery of unsaved form data.
 * Shared across all operators working on the same batch.
 * 
 * Usage:
 *   useUnsavedDraft(section, identityKey, formData, supabase, userId)
 * 
 * Example:
 *   useUnsavedDraft('qc_fg', '2024-12-03|123|Product X|normal|ND1', fgDraft, supabase, userId)
 */

import { useEffect, useRef } from 'react'

/**
 * Sync form data to unsaved_drafts table on every change.
 * Auto-saves with debounce (1000ms) to avoid excessive database writes.
 * Data is shared across all operators (last write wins).
 * 
 * @param {string} section - Form section identifier (qc_fg, qc_rm, qc_ip, batch_job_card, etc.)
 * @param {string} identityKey - Unique identifier for this form instance (e.g., date|batch|product|grade|dryer)
 * @param {object} formData - Current form state to save
 * @param {object} supabase - Supabase client instance
 * @param {string} userId - Current user's UUID (tracks who last edited)
 */
export function useUnsavedDraft(section, identityKey, formData, supabase, userId) {
  const timerRef = useRef(null)

  useEffect(() => {
    // Skip if missing required parameters
    if (!section || !identityKey || !formData || !supabase) return

    // Debounce: Clear previous timer and set new one (1000ms after last change)
    if (timerRef.current) clearTimeout(timerRef.current)

    timerRef.current = setTimeout(async () => {
      try {
        // Calculate expiration: 30 days from now
        const expiresAt = new Date()
        expiresAt.setDate(expiresAt.getDate() + 30)

        console.log('[useUnsavedDraft] Syncing:', { section, identityKey, hasFormData: !!formData, userId })

        // Upsert to unsaved_drafts (insert or update if exists)
        // Batch-level: shared across all operators (not per-operator)
        const { error } = await supabase
          .from('unsaved_drafts')
          .upsert(
            {
              uid: userId,
              section: section,
              identity_key: identityKey,
              draft_data: formData,
              last_updated_at: new Date().toISOString(),
              expires_at: expiresAt.toISOString(),
            },
            {
              onConflict: 'section,identity_key', // Unique constraint (batch-level, not per-user)
            }
          )

        if (error) {
          console.warn(
            `[useUnsavedDraft] Failed to save ${section}:${identityKey}`,
            error
          )
        } else {
          console.log(`[useUnsavedDraft] Successfully synced ${section}:${identityKey}`)
        }
      } catch (err) {
        console.warn(
          `[useUnsavedDraft] Error syncing to unsaved_drafts:`,
          err.message
        )
      }
    }, 1000)

    // Cleanup: Clear timer on unmount
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [section, identityKey, formData, supabase, userId])
}

/**
 * Load unsaved draft data from database for a given section/identity.
 * Returns null if not found.
 * Data is shared across all operators (batch-level).
 * 
 * @param {string} section - Form section identifier
 * @param {string} identityKey - Unique identifier for this form instance
 * @param {object} supabase - Supabase client instance
 * @returns {Promise<object|null>} Draft data or null if not found
 */
export async function loadUnsavedDraft(section, identityKey, supabase) {
  if (!section || !identityKey || !supabase) return null

  try {
    const { data, error } = await supabase
      .from('unsaved_drafts')
      .select('draft_data, uid, last_updated_at')
      .eq('section', section)
      .eq('identity_key', identityKey)
      .maybeSingle()

    if (error) {
      console.warn(
        `[loadUnsavedDraft] Failed to load ${section}:${identityKey}`,
        error
      )
      return null
    }

    return data?.draft_data || null
  } catch (err) {
    console.warn(`[loadUnsavedDraft] Error loading unsaved draft:`, err.message)
    return null
  }
}

/**
 * Load unsaved draft metadata (all operators' edits) for a given section/identity.
 * Returns array with single record (batch-level, shared).
 * 
 * @param {string} section - Form section identifier
 * @param {string} identityKey - Unique identifier for this form instance
 * @param {object} supabase - Supabase client instance
 * @returns {Promise<array>} Array with draft record (or empty if not found)
 */
export async function loadSharedUnsavedDrafts(section, identityKey, supabase) {
  if (!section || !identityKey || !supabase) return []

  try {
    const { data, error } = await supabase
      .from('unsaved_drafts')
      .select('uid, draft_data, last_updated_at')
      .eq('section', section)
      .eq('identity_key', identityKey)

    if (error) {
      console.warn(
        `[loadSharedUnsavedDrafts] Failed to load ${section}:${identityKey}`,
        error
      )
      return []
    }

    return data || []
  } catch (err) {
    console.warn(
      `[loadSharedUnsavedDrafts] Error loading shared drafts:`,
      err.message
    )
    return []
  }
}

/**
 * Delete unsaved draft after successful save.
 * Batch-level delete (removes the shared draft for all operators).
 * 
 * @param {string} section - Form section identifier
 * @param {string} identityKey - Unique identifier for this form instance
 * @param {object} supabase - Supabase client instance
 * @returns {Promise<boolean>} true if deleted, false if error
 */
export async function deleteUnsavedDraft(section, identityKey, supabase) {
  if (!section || !identityKey || !supabase) return false

  try {
    const { error } = await supabase
      .from('unsaved_drafts')
      .delete()
      .eq('section', section)
      .eq('identity_key', identityKey)

    if (error) {
      console.warn(
        `[deleteUnsavedDraft] Failed to delete ${section}:${identityKey}`,
        error
      )
      return false
    }

    return true
  } catch (err) {
    console.warn(
      `[deleteUnsavedDraft] Error deleting unsaved draft:`,
      err.message
    )
    return false
  }
}
