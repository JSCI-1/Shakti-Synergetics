import React, { useState, useEffect, useRef } from 'react'
import { supabase, supabaseReady } from '../supabaseClient'
import { useDraft, useUserId } from '../utils/useDraft.js'
import { useSharedDraft, deleteSharedDraft, fetchLatestSaved } from '../utils/useSharedDraft.js'
import SharedStatus from './SharedStatus.jsx'
import ConfirmSaveDialog from './ConfirmSaveDialog.jsx'
import './BatchTraceability.css'

// ── 12-hour time dropdown helpers ────────────────────────────────────────────
// Option lists. Minutes are every minute (00–59) so any time is selectable.
const HOURS_12  = ['1','2','3','4','5','6','7','8','9','10','11','12']
const MINUTES   = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'))

// Parse a stored 24-hour "HH:mm" string into 12-hour parts for the dropdowns.
// Returns { h12, min, mer } or null when the value is empty / unparseable.
function parse24(v) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v || '').trim())
  if (!m) return null
  const h = parseInt(m[1], 10)
  const min = m[2]
  if (isNaN(h) || h < 0 || h > 23) return null
  const mer = h >= 12 ? 'PM' : 'AM'
  let h12 = h % 12
  if (h12 === 0) h12 = 12
  return { h12: String(h12), min, mer }
}

// Build a stored 24-hour "HH:mm" string from 12-hour parts.
function to24(h12, min, mer) {
  let h = parseInt(h12, 10) % 12          // 12 → 0
  if (mer === 'PM') h += 12               // 12 PM → 12, 1 PM → 13 …
  return String(h).padStart(2, '0') + ':' + String(min).padStart(2, '0')
}

// ── Total Running Hours auto-calculation ──────────────────────────────────────
// Which Total-Running tank each tank-dropdown value maps to. The Charge In and
// High Speed Mixing dropdowns share these HS-1/2/3/NM tank values.
const TANK_TO_TOTAL = {
  'HS-1(6000)': 'hs1',
  'HS-2(4000)': 'hs2',
  'HS-3(6000)': 'hs3',
  'NM(2000)':   'nm',
}

// Minutes since midnight for a stored "HH:mm" (null if blank/invalid).
function minutesOf(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim())
  if (!m) return null
  const h = +m[1], min = +m[2]
  if (h > 23 || min > 59) return null
  return h * 60 + min
}

// Duration in minutes between two "HH:mm" times. If stop is at/after start it's
// the plain difference; if stop is earlier it is treated as crossing midnight
// (+24h). Returns 0 when either end is missing/invalid.
function durationMins(startHHmm, stopHHmm) {
  const a = minutesOf(startHHmm), b = minutesOf(stopHHmm)
  if (a === null || b === null) return 0
  let d = b - a
  if (d < 0) d += 24 * 60                 // overnight
  return d
}

// Compute Total Running Hours per tank from all batch rows.
//
// EACH STAGE contributes its OWN running time to whatever tank IT has selected:
//   • Batch Charge In  → adds (charge_start → charge_stop) to the charge_tank
//   • High Speed Mixing→ adds (hs_start → hs_stop)         to the hs_tank
// Both the Charge In and HS Mixing dropdowns offer HS-1/2/3/NM. So if a batch
// has HS-1 in Charge In AND HS-1 in High Speed Mixing, BOTH durations add into
// HS-1's total. If Charge In uses HS-1 and HS Mixing uses HS-2, each tank gets
// its own stage's time. The times of ALL batches accumulate per tank.
// Returns { hs1, hs2, hs3, nm } as "H:MM" strings ('' when a tank has no time).
function computeTotals(rows) {
  const mins = { hs1: 0, hs2: 0, hs3: 0, nm: 0 }
  for (const r of rows || []) {
    // Batch Charge In stage → its own tank.
    const chargeKey = TANK_TO_TOTAL[r.charge_tank]
    if (chargeKey) mins[chargeKey] += durationMins(r.charge_start, r.charge_stop)
    // High Speed Mixing stage → its own tank.
    const hsKey = TANK_TO_TOTAL[r.hs_tank]
    if (hsKey) mins[hsKey] += durationMins(r.hs_start, r.hs_stop)
  }
  const fmt = m => m > 0 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}` : ''
  return { hs1: fmt(mins.hs1), hs2: fmt(mins.hs2), hs3: fmt(mins.hs3), nm: fmt(mins.nm) }
}

// ── 12-hour time cell: three dropdowns (Hour / Minute / AM-PM) ────────────────
// The cell STORES a 24-hour "HH:mm" string (the SAME format we already store →
// saved records and the DB stay compatible); the dropdowns only change the UI.
function TimeCell({ value, onChange, disabled = false }) {
  const parsed = parse24(value)        // { h12, min, mer } | null
  const h12 = parsed ? parsed.h12 : ''
  const min = parsed ? parsed.min : ''
  const mer = parsed ? parsed.mer : 'AM'

  // Rebuild "HH:mm" from whichever part changed. If both hour and minute are
  // blank, the cell is cleared (''). If only one is picked, sensible defaults
  // (hour→12, minute→00, meridiem→AM) complete a usable time.
  const update = (nextH12, nextMin, nextMer) => {
    if (nextH12 === '' && nextMin === '') { onChange(''); return }
    onChange(to24(nextH12 || '12', nextMin || '00', nextMer || 'AM'))
  }

  return (
    <div className="bt-time12">
      <select className="bt-time12-sel" value={h12} disabled={disabled}
        onChange={e => update(e.target.value, min, mer)}>
        <option value="">--</option>
        {HOURS_12.map(h => <option key={h} value={h}>{h}</option>)}
      </select>
      <span className="bt-time12-colon">:</span>
      <select className="bt-time12-sel" value={min} disabled={disabled}
        onChange={e => update(h12, e.target.value, mer)}>
        <option value="">--</option>
        {MINUTES.map(m => <option key={m} value={m}>{m}</option>)}
      </select>
      <select className="bt-time12-sel bt-time12-mer" value={mer} disabled={disabled}
        onChange={e => update(h12, min, e.target.value)}>
        <option value="AM">AM</option>
        <option value="PM">PM</option>
      </select>
    </div>
  )
}

// Batch Charge In tanks — Attrition Mills + HST only (no FST)
const CHARGE_TANKS = [
  { value: 'Attrition-1st-1.6MT', label: '1st Attrition Mill — 1.6 MT' },
  { value: 'Attrition-2nd-1.2MT', label: '2nd Attrition Mill — 1.2 MT' },
  { value: 'HST-1st-8MT',         label: 'HST 1st — 8 MT'              },
  { value: 'HST-2nd-6MT',         label: 'HST 2nd — 6 MT'              },
  { value: 'HS-1(6000)', label: 'HS-1 (6000)' },
  { value: 'HS-2(4000)', label: 'HS-2 (4000)' },
  { value: 'HS-3(6000)', label: 'HS-3 (6000)' },
  { value: 'NM(2000)',   label: 'NM (2000)'   },
]

// High Speed Mixing tanks — same as Charge (no FST)
const HS_TANKS = CHARGE_TANKS

// LST tanks — LST1, LST2, or both (LST 1/2)
const LST_TANKS = [
  { value: 'LST1',   label: 'LST 1'   },
  { value: 'LST2',   label: 'LST 2'   },
  { value: 'LST1/2', label: 'LST 1/2' },
]

// Finish Slurry tanks — FST only
const FST_TANKS = [
  { value: 'FST 1/2', label: 'FST 1/2' },
  { value: 'FST 1',   label: 'FST 1'   },
  { value: 'FST 2',   label: 'FST 2'   },
]

const TOTAL_RUNNING_TANKS = [
  { key: 'hs1', label: 'HS-1 (6000 Lt.)' },
  { key: 'hs2', label: 'HS-2 (4000 Lt.)' },
  { key: 'hs3', label: 'HS-3 (6000 Lt.)' },
  { key: 'nm',  label: 'NM (2000 Lt.)'   },
]

function emptyRow(batch_no = '', charge_tank = '') {
  return {
    id: Date.now() + Math.random(),
    batch_no,
    charge_tank,
    charge_start: '', charge_stop: '',
    hs_tank:     charge_tank,
    hs_start: '', hs_stop: '',
    lst_tank: '', lst_start: '', lst_stop: '',
    s1_start: '', s1_stop: '',
    s2_start: '', s2_stop: '',
    finish_tank: charge_tank,
    finish_start: '', finish_stop: '',
  }
}

function emptyForm(sharedBatches) {
  return {
    date: '',
    // One row per batch from Process Job Card
    rows: sharedBatches.length > 0
      ? sharedBatches.map(b => emptyRow(b.batch_no, b.tank_type))
      : [emptyRow()],
    total_hs1: '', total_hs2: '', total_hs3: '', total_nm: '',
    checked_by: '', approved_by: '',
  }
}

// True when an operator entered something in this row beyond what the Process
// Job Card pre-fills (any start/stop time or the LST tank). Such a row is never
// removed automatically.
const ENTRY_FIELDS = ['charge_start', 'charge_stop', 'hs_start', 'hs_stop', 'lst_tank', 'lst_start', 'lst_stop',
  's1_start', 's1_stop', 's2_start', 's2_stop', 'finish_start', 'finish_stop']
function rowHasEntries(r) {
  return !!r && ENTRY_FIELDS.some(f => String(r[f] ?? '').trim() !== '')
}

// yyyy-mm-dd → dd-mm-yyyy
function fmtDmy(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d || ''))
  return m ? `${m[3]}-${m[2]}-${m[1]}` : String(d || '')
}
// ISO → "14 Nov 2026, 07:40 am" (IST)
function fmtSavedAt(iso) {
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  return d.toLocaleString('en-IN', {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
    hour12: true, timeZone: 'Asia/Kolkata',
  })
}

export default function BatchTraceability({ sharedBatches = [], sharedBatchDate = '' }) {
  const uid = useUserId()
  const [form, setForm, clearFormDraft] = useDraft(`draft:${uid}:batch:traceability`, () => emptyForm([]))
  const [confirmOpen, setConfirmOpen] = useState(false)   // "Do you want to save?" popup
  const [saving, setSaving] = useState(false)
  const [saved, setSaved]   = useState(false)
  const [error, setError]   = useState('')

  // Already saved: a batch_traceability record exists for this date. Only ONE
  // record per date is allowed, so the form shows a note, becomes read-only
  // and Save is blocked. Re-checked on every date change, after this browser
  // saves, and when another operator saves (savedCheck bump).
  const [savedInfo, setSavedInfo] = useState(null)   // null | { created_at }
  const [savedCheck, setSavedCheck] = useState(0)
  useEffect(() => {
    setSavedInfo(null)
    if (!supabaseReady || !supabase || !form.date) return
    let cancelled = false
    ;(async () => {
      try {
        const { data } = await supabase
          .from('batch_traceability')
          .select('id, created_at')
          .eq('date', form.date)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle()
        if (!cancelled) setSavedInfo(data ? { created_at: data.created_at } : null)
      } catch { /* status only — never blocks the form */ }
    })()
    return () => { cancelled = true }
  }, [form.date, savedCheck])

  // Sync rows to the Process Job Card batches — ONLY when the Process Job Card
  // shows the SAME date as this form. Another date (e.g. yesterday) shows only
  // its own shared draft / saved record, never today's batches.
  //
  // One row per batch, matched POSITIONALLY so already-entered time/tank values
  // in a row are preserved when a new batch is appended (the new batch simply
  // adds a fresh trailing row). Extra rows beyond the batch count are dropped
  // ONLY when nothing was entered in them — a row with any time / LST tank is
  // kept (the operator removes it with ✕). So a Process Job Card reset (after
  // "Save Job Card", a reload, or another operator's save) can no longer wipe
  // the entered traceability rows.
  useEffect(() => {
    if (!form.date || !sharedBatchDate || form.date !== sharedBatchDate) return
    if (savedInfo) return   // saved record is shown as it was saved
    setForm(prev => {
      if (prev.date !== sharedBatchDate) return prev
      const prevRows = prev.rows || []
      const noOf = r => String((r && r.batch_no) ?? '').trim()

      // Pair every Process batch with an EXISTING row by BATCH NUMBER (never by
      // position — a position match put one batch's times on another batch's
      // row whenever the Process list was reset, reordered or shortened).
      const rowOfBatch = new Array(sharedBatches.length).fill(-1)   // batch idx → prevRows idx
      const used = new Set()
      const idxByNo = new Map()
      prevRows.forEach((r, i) => { const n = noOf(r); if (n && !idxByNo.has(n)) idxByNo.set(n, i) })
      sharedBatches.forEach((b, j) => {
        const n = String(b.batch_no ?? '').trim()
        const i = n ? idxByNo.get(n) : undefined
        if (i !== undefined && !used.has(i)) { rowOfBatch[j] = i; used.add(i) }
      })
      // A batch still unmatched (its number was just typed, or it has none yet)
      // may adopt a row that is not claimed by any batch: first a row with no
      // batch number, then — numbered batches only — a row with nothing entered.
      // A row that holds entries and a DIFFERENT batch number is never re-labelled.
      sharedBatches.forEach((b, j) => {
        if (rowOfBatch[j] !== -1) return
        const hasNo = String(b.batch_no ?? '').trim() !== ''
        let pick = prevRows.findIndex((r, i) => !used.has(i) && noOf(r) === '')
        if (pick === -1 && hasNo) pick = prevRows.findIndex((r, i) => !used.has(i) && !rowHasEntries(r))
        if (pick !== -1) { rowOfBatch[j] = pick; used.add(pick) }
      })

      // Existing rows keep their ORDER. Operator entries are preserved.
      // Batch No. is FETCHED from the Process batch; the stage tanks
      // (Charge/HS/Finish) are PRE-FILLED from its tank but stay editable (an
      // existing value is never overwritten). Rows claimed by no batch stay
      // only when something was entered in them (the operator removes them
      // with ✕); empty ones go.
      const batchOfRow = new Map()
      rowOfBatch.forEach((i, j) => { if (i !== -1) batchOfRow.set(i, sharedBatches[j]) })
      const newRows = []
      prevRows.forEach((existing, i) => {
        const b = batchOfRow.get(i)
        if (b) {
          const tank = b.tank_type || ''
          newRows.push({
            ...existing,
            batch_no:    b.batch_no || existing.batch_no || '',
            charge_tank: existing.charge_tank || tank,
            hs_tank:     existing.hs_tank     || tank,
            finish_tank: existing.finish_tank || tank,
          })
        } else if (rowHasEntries(existing)) {
          newRows.push(existing)
        }
      })
      // A batch with no row yet starts fresh (batch no. + tank pre-filled), at the end.
      rowOfBatch.forEach((i, j) => {
        if (i === -1) newRows.push(emptyRow(sharedBatches[j].batch_no, sharedBatches[j].tank_type))
      })
      return { ...prev, rows: newRows.length > 0 ? newRows : [emptyRow()] }
    })
  }, [sharedBatches, sharedBatches.length, sharedBatchDate, form.date, savedInfo])  // eslint-disable-line react-hooks/exhaustive-deps

  // Follow the Process Job Card date: whenever the operator picks (or changes)
  // the date there, this form switches to the same date. One-way — picking
  // another date HERE (to look at earlier data) never changes the Process Job
  // Card, and this form stays on that date until the Process date changes.
  const lastProcessDate = useRef(null)
  useEffect(() => {
    if (lastProcessDate.current === sharedBatchDate) return
    lastProcessDate.current = sharedBatchDate
    if (sharedBatchDate) setForm(p => (p.date === sharedBatchDate ? p : { ...p, date: sharedBatchDate }))
  }, [sharedBatchDate])  // eslint-disable-line react-hooks/exhaustive-deps

  // View-only: this form shows a different date than the Process Job Card
  // (e.g. yesterday, opened to look at earlier data). Nothing can be changed or
  // saved there; Process Job Card batches keep adding rows for the job-card date
  // (they appear when that date is selected again).
  const viewOnly = !!sharedBatchDate && !!form.date && form.date !== sharedBatchDate

  // Nothing can be edited or saved: another date than the job card, or saved.
  const readOnly = viewOnly || !!savedInfo

  const set = (k, v) => { if (readOnly && k !== 'date') return; setForm(p => ({ ...p, [k]: v })) }

  const setRow = (idx, field, val) => {
    if (readOnly) return
    setForm(p => ({
      ...p,
      rows: p.rows.map((r, i) => i === idx ? { ...r, [field]: val } : r),
    }))
  }

  // Auto-computed Total Running Hours per tank (HS-1/2/3/NM), summed across all
  // batch rows. Recomputes whenever any row's tank/times change or a batch is
  // added/removed. Kept in form.total_* so it persists with the saved record.
  const totals = computeTotals(form.rows)
  useEffect(() => {
    setForm(p => {
      if (p.total_hs1 === totals.hs1 && p.total_hs2 === totals.hs2 &&
          p.total_hs3 === totals.hs3 && p.total_nm === totals.nm) return p   // no change
      return { ...p, total_hs1: totals.hs1, total_hs2: totals.hs2, total_hs3: totals.hs3, total_nm: totals.nm }
    })
  }, [totals.hs1, totals.hs2, totals.hs3, totals.nm])  // eslint-disable-line react-hooks/exhaustive-deps

  // ── Shared draft: other Batch Operators see the times/tanks entered ──
  // Keyed by the record date; deleted when the record is saved. Totals are
  // derived from the rows, so they are not shared.
  const sharedBlob = {
    rows: form.rows,
    checked_by: form.checked_by,
    approved_by: form.approved_by,
  }

  const sharedDraft = useSharedDraft({
    section: 'batch_traceability',
    date: form.date,
    blob: sharedBlob,
    hasData: b => !readOnly && (!!(b.checked_by || b.approved_by) || (b.rows || []).some(r =>
      r.lst_tank || ['charge_start', 'charge_stop', 'hs_start', 'hs_stop', 'lst_start', 'lst_stop',
        's1_start', 's1_stop', 's2_start', 's2_stop', 'finish_start', 'finish_stop'].some(f => r[f])
    )),
    apply: m => {
      if (!m || !Array.isArray(m.rows) || m.rows.length === 0) return
      if (!m.rows.every(r => r && r.id != null)) return
      setForm(p => ({
        ...p,
        rows: m.rows,
        checked_by: m.checked_by ?? '',
        approved_by: m.approved_by ?? '',
      }))
    },
    // A date with no live draft → show its saved record (admins always; every
    // user when the form is read-only: another date, or already saved)
    loadSavedForAll: readOnly,
    loadSaved: async date => {
      const row = await fetchLatestSaved('batch_traceability', 'date', date)
      if (!row || !Array.isArray(row.rows) || row.rows.length === 0) return null
      if (!row.rows.every(r => r && r.id != null)) return null
      return { rows: row.rows, checked_by: row.checked_by || '', approved_by: row.approved_by || '' }
    },
    // Rows are merged between operators by BATCH NUMBER (or their own id when
    // there is none), never by position — so a row added/removed on one screen
    // can no longer shift the other rows' entries up or down.
    itemKey: r => {
      const n = String((r && r.batch_no) ?? '').trim()
      if (n) return 'b:' + n
      return r && r.id != null ? 'i:' + r.id : null
    },
    // The shared copy vanishing is treated as "another operator saved" ONLY when
    // the saved record really exists; otherwise the entered data is kept and
    // shared again instead of the form being wiped.
    confirmRemoteCleared: async date => {
      if (!supabaseReady || !supabase) return false
      const { data, error: e } = await supabase
        .from('batch_traceability').select('id').eq('date', date).limit(1).maybeSingle()
      return !e && !!data
    },
    // Date changed: empty the rows so the new date's shared values load
    // instead of the previous date's being copied onto it.
    onDateSwitch: () => {
      // Empty form for the new date — its own shared draft / saved record
      // loads next. Rows are re-filled from the Process Job Card only if it
      // shows this same date (sync effect above).
      setForm(p => ({ ...emptyForm([]), date: p.date }))
      setSaved(false); setError('')
    },
    onRemoteCleared: () => {
      // This record was saved by another operator: keep the date, empty the
      // rows (the saved record loads next) and re-check → "already saved" note.
      setForm(p => ({ ...emptyForm([]), date: p.date }))
      setSaved(false); setError('')
      setSavedCheck(n => n + 1)
    },
  })

  function addRow() { if (readOnly) return; setForm(p => ({ ...p, rows: [...p.rows, emptyRow()] })) }
  function removeRow(idx) {
    if (readOnly) return
    if (form.rows.length <= 1) return
    const row = form.rows[idx]
    if (rowHasEntries(row) &&
        !window.confirm(`Batch ${row.batch_no || ''} has times entered. Remove this row?\nइस बैच में समय भरे हुए हैं। यह पंक्ति हटाएँ?`)) return
    setForm(p => ({ ...p, rows: p.rows.filter((_, i) => i !== idx) }))
  }

  // Save button / Enter: run the usual checks, then ASK before saving.
  // "No" just closes the popup; the form is untouched and nothing is saved.
  function handleSubmit(e) {
    e.preventDefault()
    if (saving || readOnly) return
    if (!supabaseReady) { setError('Supabase not configured.'); return }
    if (!form.date) { setError('Select the date before saving.'); return }
    setError('')
    setConfirmOpen(true)
  }

  async function doSave() {
    if (readOnly) return
    if (!supabaseReady) { setError('Supabase not configured.'); return }
    if (!form.date) { setError('Select the date before saving.'); return }
    setSaving(true); setError(''); setSaved(false)
    const submittedDate = form.date
    // Server-side re-check: another operator may have saved this date already.
    try {
      const { data: existing } = await supabase
        .from('batch_traceability')
        .select('id, created_at')
        .eq('date', submittedDate)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (existing) {
        setSaving(false)
        setSavedInfo({ created_at: existing.created_at })
        setError('The record for this date is already saved. It cannot be saved again.')
        return
      }
    } catch { /* the insert below still runs; the note appears on the next check */ }
    const { error: err } = await supabase.from('batch_traceability').insert([{
      date: form.date || null, rows: form.rows,
      total_hs1: form.total_hs1, total_hs2: form.total_hs2,
      total_hs3: form.total_hs3, total_nm: form.total_nm,
      checked_by: form.checked_by, approved_by: form.approved_by,
    }])
    setSaving(false)
    if (err) setError(err.message)
    else {
      setSaved(true)
      sharedDraft.suppress()
      deleteSharedDraft('batch_traceability', submittedDate)
      // Keep showing what was just saved (now read-only) with the note.
      setSavedInfo({ created_at: new Date().toISOString() })
    }
  }

  // ── Single 12-hour time cell ────────────────────────────────────────────────
  // One text box per time. The operator types a time like "230 pm" or "2:30 PM"
  // and it is normalised to "hh:mm AM/PM" on blur/Enter. The VALUE is still
  // STORED as a 24-hour "HH:mm" string (unchanged format → existing saved records
  // and the DB stay compatible); only what's shown/typed is 12-hour.
  const TC = ({ row, field, ri }) => (
    <td className="bt-td-time">
      <TimeCell value={row[field] ?? ''} onChange={v => setRow(ri, field, v)} disabled={readOnly} />
    </td>
  )

  const SC = ({ row, field, ri, options }) => (
    <td className="bt-td-sm">
      <select className="bt-select-cell" disabled={readOnly}
        value={row[field] ?? ''}
        onChange={e => setRow(ri, field, e.target.value)}>
        <option value="">—</option>
        {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </td>
  )

  return (
    <div className="bt-wrapper">
      <ConfirmSaveDialog
        open={confirmOpen}
        onNo={() => setConfirmOpen(false)}
        onYes={() => { setConfirmOpen(false); doSave() }}
      />
      <div className="bt-title-bar">
        <div className="bt-title-main">
          Batch Traceability Records / <span className="bt-title-hi">बैच ट्रेसेबिलिटी रिकॉर्ड</span>
        </div>
      </div>

      <form className="bt-form" onSubmit={handleSubmit}>

        {savedInfo && (
          <div className="bt-success" style={{ marginBottom: '8px' }}>
            🔒 The Batch Traceability record for {fmtDmy(form.date)} is already saved
            {savedInfo.created_at ? ` (on ${fmtSavedAt(savedInfo.created_at)})` : ''}. It cannot be saved again.
            {' '}/ इस तारीख का रिकॉर्ड पहले ही सहेजा जा चुका है, इसे दोबारा सहेजा नहीं जा सकता।
          </div>
        )}
        {viewOnly && !savedInfo && (
          <div className="bt-error" style={{ background: '#fff8e1', color: '#7a5a00', borderColor: '#f0d58c' }}>
            View only — this date is different from the Process Job Card date ({sharedBatchDate}).
            Earlier data can be viewed here but not changed. / केवल देखने के लिए
          </div>
        )}
        <div className="bt-meta-bar">
          <div className="bt-meta-field">
            <label className="bt-label">Date / <span className="bt-label-hi">तारीख</span></label>
            <input type="date" className="bt-input"
              value={form.date} onChange={e => set('date', e.target.value)} />
          </div>
        </div>

        <SharedStatus date={form.date} syncInfo={sharedDraft.syncInfo} />

        {/* ══ TABLE ══ */}
        <div className="bt-table-scroll">
          <table className="bt-table">
            <thead>
              <tr className="bt-thead-r1">
                <th className="bt-th-sticky bt-th-batch" rowSpan={2}>
                  Batch No.<br /><span className="bt-hi">बैच नं.</span>
                </th>
                <th colSpan={3} className="bt-th-group">
                  Batch Charge In<br /><span className="bt-hi">बैच चार्ज इन</span>
                </th>
                <th colSpan={3} className="bt-th-group">
                  High Speed Mixing<br /><span className="bt-hi">हाई स्पीड मिक्सिंग</span>
                </th>
                <th colSpan={3} className="bt-th-group">
                  Transfer HS to LS (LST 1/2)<br /><span className="bt-hi">HS से LS ट्रांसफर</span>
                </th>
                <th colSpan={2} className="bt-th-group">
                  1st Storage<br /><span className="bt-hi">प्रथम स्टोरेज</span>
                </th>
                <th colSpan={2} className="bt-th-group">
                  2nd Storage<br /><span className="bt-hi">द्वितीय स्टोरेज</span>
                </th>
                <th colSpan={3} className="bt-th-group">
                  Finish Slurry<br /><span className="bt-hi">फिनिश स्लरी</span>
                </th>
                <th rowSpan={2} className="bt-th-del"></th>
              </tr>
              <tr className="bt-thead-r2">
                <th>Tank<br /><span className="bt-hi">टैंक</span></th>
                <th>Start<br /><span className="bt-hi">शुरू</span></th>
                <th>Stop<br /><span className="bt-hi">बंद</span></th>
                <th>Tank<br /><span className="bt-hi">टैंक</span></th>
                <th>Start<br /><span className="bt-hi">शुरू</span></th>
                <th>Stop<br /><span className="bt-hi">बंद</span></th>
                <th>Tank<br /><span className="bt-hi">टैंक</span></th>
                <th>Start<br /><span className="bt-hi">शुरू</span></th>
                <th>Stop<br /><span className="bt-hi">बंद</span></th>
                <th>Start<br /><span className="bt-hi">शुरू</span></th>
                <th>Stop<br /><span className="bt-hi">बंद</span></th>
                <th>Start<br /><span className="bt-hi">शुरू</span></th>
                <th>Stop<br /><span className="bt-hi">बंद</span></th>
                <th>Tank<br /><span className="bt-hi">टैंक</span></th>
                <th>Start<br /><span className="bt-hi">शुरू</span></th>
                <th>Stop<br /><span className="bt-hi">बंद</span></th>
              </tr>
            </thead>
            <tbody>
              {form.rows.map((row, ri) => (
                <tr key={row.id} className={ri % 2 === 0 ? '' : 'bt-tr-alt'}>
                  <td className="bt-td-sticky bt-td-batch">
                    <input className="bt-input-cell" readOnly={readOnly}
                      placeholder="Batch No. / बैच नं."
                      value={row.batch_no}
                      onChange={e => setRow(ri, 'batch_no', e.target.value)} />
                  </td>
                  <SC row={row} field="charge_tank"  ri={ri} options={CHARGE_TANKS} />
                  <TC row={row} field="charge_start" ri={ri} />
                  <TC row={row} field="charge_stop"  ri={ri} />
                  <SC row={row} field="hs_tank"  ri={ri} options={HS_TANKS} />
                  <TC row={row} field="hs_start"  ri={ri} />
                  <TC row={row} field="hs_stop"   ri={ri} />
                  <SC row={row} field="lst_tank"  ri={ri} options={LST_TANKS} />
                  <TC row={row} field="lst_start" ri={ri} />
                  <TC row={row} field="lst_stop"  ri={ri} />
                  <TC row={row} field="s1_start"  ri={ri} />
                  <TC row={row} field="s1_stop"   ri={ri} />
                  <TC row={row} field="s2_start"  ri={ri} />
                  <TC row={row} field="s2_stop"   ri={ri} />
                  <SC row={row} field="finish_tank"  ri={ri} options={FST_TANKS} />
                  <TC row={row} field="finish_start" ri={ri} />
                  <TC row={row} field="finish_stop"  ri={ri} />
                  <td className="bt-td-del">
                    {!readOnly && form.rows.length > 1 && (
                      <button type="button" className="bt-del-btn" onClick={() => removeRow(ri)}>✕</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="bt-controls-bar">
          <button type="button" className="bt-add-btn" onClick={addRow} disabled={readOnly}>
            + Add Batch Row / <span style={{fontSize:'10px'}}>बैच पंक्ति जोड़ें</span>
          </button>
        </div>

        <div className="bt-total-section">
          <div className="bt-section-title">
            Total Running Hours / <span style={{fontWeight:'400',fontSize:'11px'}}>कुल चलने के घंटे</span>
          </div>
          <div className="bt-total-grid">
            {TOTAL_RUNNING_TANKS.map(t => (
              <div key={t.key} className="bt-total-field">
                <label className="bt-label">{t.label}</label>
                <input className="bt-input bt-total-auto" placeholder="0:00"
                  value={totals[t.key] || ''} readOnly tabIndex={-1}
                  title="Auto-calculated from batch start → stop times (H:MM)" />
              </div>
            ))}
          </div>
        </div>

        <div className="bt-sig-bar">
          <div className="bt-sig-field">
            <label className="bt-label">Checked By / <span className="bt-label-hi">जाँच की गई</span></label>
            <input className="bt-input" placeholder="Name / नाम"
              value={form.checked_by} readOnly={readOnly} onChange={e => set('checked_by', e.target.value)} />
          </div>
          <div className="bt-sig-field">
            <label className="bt-label">Approved By / <span className="bt-label-hi">अनुमोदित</span></label>
            <input className="bt-input" placeholder="Name / नाम"
              value={form.approved_by} readOnly={readOnly} onChange={e => set('approved_by', e.target.value)} />
          </div>
        </div>

        <div className="bt-actions">
          {error && <div className="bt-error">Error: {error}</div>}
          {saved  && <div className="bt-success">✓ Saved successfully / सफलतापूर्वक सहेजा गया</div>}
          <button type="submit" className="bt-save-btn" disabled={saving || readOnly}>
            {saving ? 'Saving…' : savedInfo ? '🔒 Already Saved / पहले ही सहेजा गया' : 'Save Record / रिकॉर्ड सहेजें'}
          </button>
          <button type="button" className="bt-reset-btn" disabled={readOnly}
            onClick={() => { clearFormDraft(); setSaved(false); setError('') }}>
            Reset / रीसेट
          </button>
        </div>

      </form>
    </div>
  )
}
