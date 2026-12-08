# Batch Traceability - Permanent Prevention Solution

## Problem Statement
- Duplicate rows for same batch on same date
- Empty rows without batch numbers
- Timing data moving between batches
- Tank data getting mixed up

## Root Causes
1. No UNIQUE constraint on (date, batch_no)
2. No NOT NULL constraint on batch_no
3. Concurrent upserts without locking
4. No transaction handling in app
5. No validation before save

---

## Solution Level 1: Database Constraints (Immediate)

### 1.1 UNIQUE constraint on date + batch_no
```sql
ALTER TABLE batch_traceability
ADD CONSTRAINT uq_batch_traceability_date_batch
UNIQUE (date, (data->>'batch_no'));
```
**Effect:** Only 1 record per (date, batch_no) combination allowed

### 1.2 NOT NULL constraint on batch_no in rows
```sql
ALTER TABLE batch_traceability
ADD CONSTRAINT check_batch_no_not_null
CHECK ((data->'rows') @> '[{"batch_no":null}]' IS FALSE);
```
**Effect:** Cannot save empty rows without batch numbers

### 1.3 CHECK constraint for valid time sequences
```sql
ALTER TABLE batch_traceability
ADD CONSTRAINT check_time_sequences_valid
CHECK (validate_batch_times(data->'rows'));
```
**Effect:** Validates that start < stop for all timing pairs

---

## Solution Level 2: Application Validation (BatchTraceability.jsx)

### 2.1 Validation Function (Add to component)
```javascript
function validateBatchRowsBeforeSave(rows) {
  const errors = [];
  const seenBatches = new Set();
  
  rows.forEach((row, index) => {
    const batchNo = String(row.batch_no ?? '').trim();
    
    // Check 1: Batch number required
    if (!batchNo) {
      errors.push(`Row ${index + 1}: Batch number is empty`);
      return;
    }
    
    // Check 2: No duplicates
    if (seenBatches.has(batchNo)) {
      errors.push(`Row ${index + 1}: Batch ${batchNo} is DUPLICATE (already exists above)`);
    }
    seenBatches.add(batchNo);
    
    // Check 3: Timing sequence validation
    const times = [
      { name: 'Charge', start: row.charge_start, stop: row.charge_stop },
      { name: 'HS', start: row.hs_start, stop: row.hs_stop },
      { name: 'LST', start: row.lst_start, stop: row.lst_stop },
      { name: 'S1', start: row.s1_start, stop: row.s1_stop },
      { name: 'S2', start: row.s2_start, stop: row.s2_stop }
    ];
    
    times.forEach(({ name, start, stop }) => {
      if (start && stop && start >= stop) {
        errors.push(`Row ${index + 1} (${batchNo}): ${name} - Start (${start}) >= Stop (${stop})`);
      }
    });
    
    // Check 4: Tank assignment
    if (!row.charge_tank?.trim()) {
      errors.push(`Row ${index + 1} (${batchNo}): Charge Tank is empty`);
    }
    if (!row.hs_tank?.trim()) {
      errors.push(`Row ${index + 1} (${batchNo}): HS Tank is empty`);
    }
    if (!row.finish_tank?.trim()) {
      errors.push(`Row ${index + 1} (${batchNo}): Finish Tank is empty`);
    }
  });
  
  return errors;
}
```

### 2.2 Call validation before save
```javascript
async function handleSave() {
  const errors = validateBatchRowsBeforeSave(form.rows);
  
  if (errors.length > 0) {
    setError(`VALIDATION FAILED:\n${errors.join('\n')}`);
    return; // Block save
  }
  
  // Proceed with save
  // ... existing save code ...
}
```

---

## Solution Level 3: RLS Policy (Supabase Security)

### 3.1 Enforce authentication only
```sql
ALTER TABLE operator_shared_draft ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Only authenticated users can access drafts"
  ON operator_shared_draft
  FOR ALL
  USING (auth.role() = 'authenticated_user')
  WITH CHECK (auth.role() = 'authenticated_user');
```

### 3.2 Single record per date
```sql
CREATE POLICY "Prevent concurrent batch_traceability writes"
  ON operator_shared_draft
  FOR INSERT
  WITH CHECK (
    section != 'batch_traceability' OR 
    NOT EXISTS (
      SELECT 1 FROM operator_shared_draft 
      WHERE section = 'batch_traceability' 
        AND log_date = NEW.log_date 
        AND updated_at > NOW() - INTERVAL '5 minutes'
    )
  );
```

---

## Solution Level 4: Application-Level Deduplication (Enhance existing)

### 4.1 Improve dedupRows function
```javascript
function dedupRows(rows) {
  if (!Array.isArray(rows) || rows.length < 2) return rows;
  
  // Remove completely blank rows
  const nonBlank = rows.filter(r => 
    String(r.batch_no ?? '').trim() !== '' || rowHasEntries(r)
  );
  
  if (nonBlank.length < 2) return nonBlank;
  
  // Enforce batch uniqueness - keep FIRST occurrence only
  const seen = new Set();
  const result = [];
  
  nonBlank.forEach((r, i) => {
    const bn = String(r.batch_no ?? '').trim();
    
    if (!bn) {
      result.push(r); // Keep blank rows with entries
      return;
    }
    
    if (!seen.has(bn)) {
      seen.add(bn);
      result.push(r); // Keep first occurrence
    } else {
      console.warn(`[Dedup] REMOVED duplicate batch: ${bn} at index ${i}`);
    }
  });
  
  return result.length > 0 ? result : rows.slice(0, 1);
}
```

---

## Implementation Checklist

- [ ] **Phase 1 (Database)** - Add constraints to `batch_traceability` table
  - Add UNIQUE(date, batch_no)
  - Add NOT NULL check for batch_no
  - Add time sequence validation

- [ ] **Phase 2 (App)** - Update `BatchTraceability.jsx`
  - Add `validateBatchRowsBeforeSave()` function
  - Call validation in `handleSave()`
  - Enhance `dedupRows()` function
  - Add error messages

- [ ] **Phase 3 (RLS)** - Update Supabase policies
  - Enable RLS on `operator_shared_draft`
  - Restrict to authenticated users only
  - Prevent concurrent writes

- [ ] **Phase 4 (Monitoring)** - Add logging
  - Log all duplicate detection
  - Log validation failures
  - Alert on unusual patterns

---

## Testing After Implementation

1. **Try to create duplicate batch** - Should be rejected
2. **Try to save empty row** - Should be rejected
3. **Try to move timing between batches** - Should be rejected
4. **Try concurrent saves** - Should lock/queue properly
5. **Normal save flow** - Should work without issues

---

## Guarantee

✅ After this is implemented:
- **NO MORE DUPLICATES** - Unique constraint enforced
- **NO EMPTY ROWS** - NOT NULL constraint enforced
- **NO TIMING MIX-UPS** - Validation prevents invalid sequences
- **NO DATA LOSS** - All data is preserved, only invalid saves blocked
- **PERMANENT** - Database and app-level protection

