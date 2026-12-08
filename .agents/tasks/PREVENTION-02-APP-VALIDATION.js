// ============================================================================
// PHASE 2: APPLICATION VALIDATION - Add to BatchTraceability.jsx
// ============================================================================
// Add these functions to prevent invalid data before it reaches the database

/**
 * Validate all batch traceability rows before saving
 * Returns array of error messages (empty = valid)
 */
function validateBatchRowsBeforeSave(rows) {
  const errors = [];
  const seenBatches = new Set();
  
  if (!Array.isArray(rows) || rows.length === 0) {
    errors.push('No batches to save');
    return errors;
  }
  
  rows.forEach((row, index) => {
    const batchNo = String(row.batch_no ?? '').trim();
    
    // ===== CHECK 1: Batch number must exist =====
    if (!batchNo) {
      errors.push(`Row ${index + 1}: EMPTY - Batch number is required (must not be blank)`);
      return;
    }
    
    // ===== CHECK 2: No duplicate batch numbers =====
    if (seenBatches.has(batchNo)) {
      errors.push(`Row ${index + 1}: DUPLICATE - Batch ${batchNo} already exists in this form`);
    } else {
      seenBatches.add(batchNo);
    }
    
    // ===== CHECK 3: Tank assignments must exist =====
    const chargeTank = String(row.charge_tank ?? '').trim();
    const hsTank = String(row.hs_tank ?? '').trim();
    const finishTank = String(row.finish_tank ?? '').trim();
    
    if (!chargeTask) {
      errors.push(`Row ${index + 1} (${batchNo}): Charge Tank is EMPTY`);
    }
    if (!hsTask) {
      errors.push(`Row ${index + 1} (${batchNo}): HS Tank is EMPTY`);
    }
    if (!finishTank) {
      errors.push(`Row ${index + 1} (${batchNo}): Finish Tank is EMPTY`);
    }
    
    // ===== CHECK 4: Timing sequence validation =====
    const timingChecks = [
      { name: 'Charge', start: row.charge_start, stop: row.charge_stop },
      { name: 'HS Mixing', start: row.hs_start, stop: row.hs_stop },
      { name: 'LST Transfer', start: row.lst_start, stop: row.lst_stop },
      { name: '1st Storage', start: row.s1_start, stop: row.s1_stop },
      { name: '2nd Storage', start: row.s2_start, stop: row.s2_stop }
    ];
    
    timingChecks.forEach(({ name, start, stop }) => {
      const startStr = String(start ?? '').trim();
      const stopStr = String(stop ?? '').trim();
      
      // Both must be filled
      if (startStr && !stopStr) {
        errors.push(`Row ${index + 1} (${batchNo}): ${name} - Start time filled but Stop is EMPTY`);
      }
      if (!startStr && stopStr) {
        errors.push(`Row ${index + 1} (${batchNo}): ${name} - Stop time filled but Start is EMPTY`);
      }
      
      // Start must be before stop
      if (startStr && stopStr && startStr >= stopStr) {
        errors.push(`Row ${index + 1} (${batchNo}): ${name} - Start time (${startStr}) >= Stop time (${stopStr})`);
      }
    });
  });
  
  return errors;
}

/**
 * Enhanced deduplication - removes duplicates and enforces uniqueness
 */
function dedupRows(rows) {
  if (!Array.isArray(rows) || rows.length < 2) return rows;
  
  // Step 1: Remove completely blank rows
  const nonBlank = rows.filter(r => 
    String(r.batch_no ?? '').trim() !== '' || rowHasEntries(r)
  );
  
  if (nonBlank.length < 2) return nonBlank;
  
  // Step 2: Enforce batch uniqueness - keep FIRST occurrence of each batch
  const seen = new Set();
  const result = [];
  const removed = [];
  
  nonBlank.forEach((r, i) => {
    const bn = String(r.batch_no ?? '').trim();
    
    if (!bn) {
      // Keep blank rows that have entries (operator added data)
      result.push(r);
      return;
    }
    
    if (!seen.has(bn)) {
      seen.add(bn);
      result.push(r);
    } else {
      removed.push({ index: i, batchNo: bn });
      console.warn(`[Dedup] REMOVED duplicate: Batch ${bn} at row ${i + 1}`);
    }
  });
  
  if (removed.length > 0) {
    console.log(`[Dedup] Removed ${removed.length} duplicate rows:`, removed);
  }
  
  return result.length > 0 ? result : rows.slice(0, 1);
}

/**
 * Update handleSave to use validation
 * Replace existing handleSave function with this:
 */
async function handleSave() {
  setError('');
  setSaving(true);
  
  try {
    // ===== VALIDATE before save =====
    const validationErrors = validateBatchRowsBeforeSave(form.rows);
    
    if (validationErrors.length > 0) {
      const errorMsg = `❌ CANNOT SAVE - Fix these errors:\n\n${validationErrors.join('\n')}`;
      setError(errorMsg);
      console.error('[Save Blocked]', validationErrors);
      setSaving(false);
      return; // Block save
    }
    
    // ===== Dedup rows =====
    const dedupedRows = dedupRows(form.rows);
    
    // ===== Proceed with save =====
    const { error } = await supabase
      .from('batch_traceability')
      .insert({
        date: form.date,
        rows: dedupedRows,
        checked_by: form.checked_by,
        approved_by: form.approved_by,
      });
    
    if (error) {
      console.error('[Save Error]', error);
      setError(`Save failed: ${error.message}`);
      setSaving(false);
      return;
    }
    
    setSaved(true);
    clearFormDraft();
    
    // Success message
    setError(''); // Clear any previous errors
    console.log('[Save Success] Batch Traceability saved for', form.date);
    
  } catch (err) {
    console.error('[Save Exception]', err);
    setError(`Unexpected error: ${err.message}`);
  } finally {
    setSaving(false);
  }
}
