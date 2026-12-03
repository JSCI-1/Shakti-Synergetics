# QC Live Draft Flow (Migration 076)

## Overview
New clean live sync mechanism for QC (RM, IP, FG) data between QC component and Production Activity.

## Database Table: `qc_live_draft`

### Purpose
- Stores **live drafts** as operators fill QC forms
- Enables **real-time sync** to Production Activity
- Tracks all three tabs: **RM**, **IP**, **FG**
- Automatic cleanup prevents stale data

### Schema
```sql
qc_live_draft (
  id              uuid primary key
  uid             text        -- operator's user ID
  tab             text        -- 'rm', 'ip', or 'fg'
  batch_no        text        -- batch number (if applicable)
  date            text        -- date of QC record
  grade           text        -- grade/material info
  material        text        -- for RM: material type
  product         text        -- for FG: product type
  values          jsonb       -- complete form data
  saved_at        timestamptz -- set when operator saves
  updated_at      timestamptz -- last activity time
  created_at      timestamptz -- when row was created
)
```

### Unique Constraint
One row per operator per QC entry:
```sql
unique (uid, tab, batch_no, date)
```

## Data Flow

### 1. Operator Fills QC Form (RM, IP, or FG)
```
Operator types in QC component
    ↓
State updates (rmDraft, ipDraft, fgDraft)
    ↓
pushLiveActivity() triggers (debounced, every field change)
    ↓
buildLiveValues() extracts form data
    ↓
Upsert to qc_live_draft table
    ↓
Real-time subscription notifies Production Activity
    ↓
Production Activity shows "✏️ In Progress — Still Being Filled"
```

### 2. Operator Saves QC Record
```
Operator clicks "Save" in QC component
    ↓
Data saved to quality_control_records table
    ↓
qc_live_draft row updated: saved_at = now()
    ↓
Cleanup function marks row for deletion
    ↓
Production Activity shows "✅ Saved Record"
```

### 3. Auto-Cleanup
Two scenarios:

**Unsaved Drafts:**
- After **12 hours of inactivity** → auto-deleted
- Keeps Production Activity clean

**Saved Drafts:**
- After **save** (immediately) → deleted
- Data now lives permanently in `quality_control_records`

## QC Component Changes

### File: `src/components/QualityCheck/QualityCheck.jsx`

**What changed:**
- All references to `qc_activity_live` → `qc_live_draft`
- All references to `qc_activity_live_cleanup()` → `qc_live_draft_cleanup()`
- Dedup key simplified: `(uid, tab, batch_no, date)` (removed `dryer`)

**Key functions affected:**
- `pushLiveActivity(tab)` — writes form state to `qc_live_draft`
- `buildLiveValues(tab)` — extracts form data from state
- Cleanup call in `useEffect` — calls `qc_live_draft_cleanup()`

## Production Activity Changes

### File: `src/components/ProductionActivity.jsx`

**What changed:**
- Fetch query changed from `qc_activity_live` → `qc_live_draft`
- Real-time subscription listening to `qc_live_draft` table
- Modal displays data from `qc_live_draft` rows

**Key features:**
- Displays both **live (unsaved)** and **saved** QC records
- Shows status: ✏️ "In Progress" vs ✅ "Saved"
- Click row → opens modal with QC details
- Real-time updates as operator types

## Data Retention & Safety

### Unsaved Drafts
- Stored temporarily in `qc_live_draft`
- Expires after 12 hours of inactivity
- If operator never saves → auto-deleted by cleanup function

### Saved Records
- Original data saved to `quality_control_records` table
- Permanent storage for audits and traceability
- `qc_live_draft` row marked as `saved_at = now()`
- Row deleted by cleanup after save

### Key Safety Features
1. **User isolation** — each operator can only see/modify their own rows (RLS)
2. **Deduplication** — one row per operator per (tab, batch_no, date)
3. **Automatic cleanup** — prevents table bloat
4. **Real-time sync** — Production Activity always shows current state
5. **Permanent records** — `quality_control_records` is the source of truth

## Testing Checklist

- [ ] Operator fills RM → Production Activity shows ✏️ In Progress (live)
- [ ] Operator fills IP → Production Activity shows ✏️ In Progress (live)
- [ ] Operator fills FG → Production Activity shows ✏️ In Progress (live)
- [ ] Operator saves → Production Activity shows ✅ Saved Record
- [ ] Modal opens when clicking QC row in Production Activity
- [ ] Data persists in `quality_control_records` table after save
- [ ] Unsaved drafts auto-delete after 12 hours of inactivity
- [ ] No errors in browser console or Supabase logs

## Troubleshooting

### Live data not showing in Production Activity
1. Check browser console for errors
2. Verify `qc_live_draft` table exists (run migration 076)
3. Check real-time subscription is active (network tab, WebSocket)
4. Verify operator is logged in (uid is set)

### Stale data visible after save
1. Cleanup function should run automatically
2. Can manually run: `SELECT pg_sleep(1); DELETE FROM qc_live_draft WHERE saved_at IS NOT NULL;`

### Data lost after refresh
1. Unsaved drafts in `qc_live_draft` are temporary (by design)
2. Saved data lives in `quality_control_records` and persists

## Migration Path

1. **Backend:** Run migration 076 to create `qc_live_draft` table
2. **Frontend:** Deploy updated QC and ProductionActivity components
3. **Fallback:** Old `qc_activity_live` table can coexist during transition
