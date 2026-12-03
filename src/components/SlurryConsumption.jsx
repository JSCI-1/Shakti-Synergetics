import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react'
import { supabase, supabaseReady } from '../supabaseClient'
import { useDraft, useUserId } from '../utils/useDraft.js'
import { useSharedDraft, deleteSharedDraft, canon } from '../utils/useSharedDraft.js'
import { formatDate as fmtDate } from '../utils/formatDate.js'
import SharedStatus from './SharedStatus.jsx'
import ConfirmSaveDialog from './ConfirmSaveDialog.jsx'
import './SlurryConsumption.css'

function todayISO() { return new Date().toISOString().slice(0, 10) }
function yesterdayISO() {
  const d = new Date(); d.setDate(d.getDate() - 1)
  return d.toISOString().slice(0, 10)
}
function stamp12hr() {
  return new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true })
}

// '' / not a number → null; 0 and negatives are kept (Diff. can be 0 or negative)
function numOrNull(v) {
  const n = parseFloat(v)
  return Number.isFinite(n) ? n : null
}

function emptyForm() {
  return {
    opening_bal: '', total_batches: '', closing_bal: '',
    slurry_consumed: '', production: '',
    diff: '', cumulative_diff: '',   // entered by hand (no formula)
    prepared_by: '', qc_lab: '', store_dept: '',
    sanction_by: '', approved_by: '', timestamp: '',
  }
}

const COL_HEADERS = (
  <tr>
    <th className="sc-th-sticky sc-th-date">Date<br /><span className="sc-hi">तारीख</span></th>
    <th>Slurry (Solid)<br />Opening Bal.<br /><span className="sc-hi">शुरुआती शेष</span></th>
    <th>Total Weight<br />of Batches<br /><span className="sc-hi">बैच वजन</span></th>
    <th>Slurry (Solid)<br />Closing Bal.<br /><span className="sc-hi">समापन शेष</span></th>
    <th>Slurry<br />Consumed<br /><span className="sc-hi">खपत</span></th>
    <th>Production<br /><span className="sc-hi">उत्पादन</span></th>
    <th className="sc-th-calc">Diff.<br />(Consumed−Prod.)<br /><span className="sc-hi">अंतर</span></th>
    <th className="sc-th-calc">Cumulative<br />Diff.<br /><span className="sc-hi">संचयी अंतर</span></th>
    <th>Prepared By<br /><span className="sc-hi">तैयार किया</span></th>
    <th>QC Lab</th>
    <th>Store Dept.</th>
    <th>Sanction By<br /><span className="sc-hi">स्वीकृत</span></th>
    <th>Approved By<br /><span className="sc-hi">अनुमोदित</span></th>
    <th>Timestamp<br /><span className="sc-hi">समय</span></th>
    <th>Save<br /><span className="sc-hi">सहेजें</span></th>
  </tr>
)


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

export default function SlurryConsumption() {
  const uid = useUserId()
  // ── Entry for the date the operator selects (defaults to today) ──
  const [entryDate, setEntryDateRaw] = useDraft(`draft:${uid}:batch:consumptionDate`, todayISO())
  const [form, setForm, clearFormDraft] = useDraft(`draft:${uid}:batch:consumption`, emptyForm())
  const [confirmOpen, setConfirmOpen] = useState(false)   // "Do you want to save?" popup
  const [saving, setSaving] = useState(false)
  const [saved, setSaved]   = useState(false)
  const [error, setError]   = useState('')
  const savedSnap = useRef('')   // canon() of today's already-saved record
  // Already saved: a report exists for the selected date (one per date) →
  // note + locked entry + Save blocked. Set by loadPrevCumDiff below.
  const [savedInfo, setSavedInfo] = useState(null)   // null | { created_at }
  const locked = !!savedInfo

  // ── History viewer ──
  const [histDate, setHistDate]   = useState(yesterdayISO())
  const [histRow, setHistRow]     = useState(null)
  const [histCum, setHistCum]     = useState(null)
  const [histLoading, setHistLoading] = useState(false)

  const set = (k, v) => setForm(p => ({ ...p, [k]: v }))

  // Looks up whether the selected date is already saved (and loads it). Diff. and
  // Cumulative Diff. are typed by the operator — nothing is calculated.
  const loadPrevCumDiff = useCallback(async () => {
    if (!supabaseReady || !entryDate) return
    const { data } = await supabase.from('slurry_consumption').select('rows, created_at')
    if (!data) return

    // Is the selected date already saved? (newest save wins for the note)
    const savedFor = data
      .filter(r => (r.rows || []).some(x => x && x.date === entryDate))
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0]
    setSavedInfo(savedFor ? { created_at: savedFor.created_at } : null)

    // Pre-fill the selected date if already saved
    const existing = data.flatMap(r => r.rows || []).find(r => r.date === entryDate)
    if (existing) {
      const loaded = {
        opening_bal:     existing.opening_bal     != null ? String(existing.opening_bal)     : '',
        total_batches:   existing.total_batches   != null ? String(existing.total_batches)   : '',
        closing_bal:     existing.closing_bal     != null ? String(existing.closing_bal)     : '',
        slurry_consumed: existing.slurry_consumed != null ? String(existing.slurry_consumed) : '',
        production:      existing.production      != null ? String(existing.production)      : '',
        diff:            existing.diff            != null ? String(existing.diff)            : '',
        cumulative_diff: existing.cumulative_diff != null ? String(existing.cumulative_diff) : '',
        prepared_by:     existing.prepared_by     || '',
        qc_lab:          existing.qc_lab          || '',
        store_dept:      existing.store_dept      || '',
        sanction_by:     existing.sanction_by     || '',
        approved_by:     existing.approved_by     || '',
        timestamp:       existing.timestamp       || '',
      }
      // Remember the saved record so it is not re-uploaded as a shared draft
      savedSnap.current = canon(loaded)
      setForm(loaded)
    }
  }, [entryDate])

  useEffect(() => { loadPrevCumDiff() }, [loadPrevCumDiff])

  // Operator picks another date: start that date's entry from a clean form
  // (the saved record / shared draft for it, if any, loads in right after).
  function changeEntryDate(v) {
    if (!v || v === entryDate) return
    savedSnap.current = ''
    clearFormDraft()
    setSaved(false); setError('')
    setSavedInfo(null)
    setEntryDateRaw(v)
  }

  // ── Shared draft: other Batch Operators see the values for the selected date ──
  // Keyed by the selected date; deleted when the report is saved.
  const sharedDraft = useSharedDraft({
    section: 'slurry_consumption',
    date: entryDate,
    blob: form,
    hasData: b => !locked && canon(b) !== savedSnap.current && Object.values(b).some(v => v !== '' && v != null),
    apply: m => {
      if (m && typeof m === 'object') setForm(p => ({ ...p, ...m }))
    },
    onRemoteCleared: () => {
      // The report for this date was saved by another operator.
      clearFormDraft(); setSaved(false); setError('')
      loadPrevCumDiff()
    },
  })

  // Load a specific past date for history viewer
  const loadHistRow = useCallback(async (selectedDate) => {
    if (!supabaseReady || !selectedDate) return
    setHistLoading(true)
    const { data } = await supabase.from('slurry_consumption').select('rows')
    setHistLoading(false)
    if (!data) { setHistRow(null); setHistCum(null); return }

    const all = data.flatMap(r => r.rows || []).filter(r => r.date)

    const row = all.find(r => r.date === selectedDate)
    if (row) {
      setHistRow(row)
      // Use the stored cumulative_diff directly
      setHistCum(row.cumulative_diff != null ? parseFloat(row.cumulative_diff) : null)
    } else {
      setHistRow(null)
      setHistCum(null)
    }
  }, [])

  useEffect(() => { loadHistRow(histDate) }, [histDate, loadHistRow])

  function stampTime() {
    if (locked) return
    if (form.timestamp) return
    set('timestamp', stamp12hr())
  }

  // Save button: run the usual checks, then ASK before saving.
  // "No" just closes the popup; the form is untouched and nothing is saved.
  function handleSubmit() {
    if (saving) return
    if (!supabaseReady) { setError('Supabase not configured.'); return }
    if (locked) return
    if (!entryDate) { setError('Select the date before saving.'); return }
    setError('')
    setConfirmOpen(true)
  }

  async function doSave() {
    if (!supabaseReady) { setError('Supabase not configured.'); return }
    if (locked) return
    if (!entryDate) { setError('Select the date before saving.'); return }
    setSaving(true); setError(''); setSaved(false)
    // Server-side re-check: another operator may have saved this date already.
    try {
      const { data: all } = await supabase.from('slurry_consumption').select('rows, created_at')
      const existing = (all || []).find(r => (r.rows || []).some(x => x && x.date === entryDate))
      if (existing) {
        setSaving(false)
        setSavedInfo({ created_at: existing.created_at })
        setError('The report for this date is already saved. It cannot be saved again.')
        loadPrevCumDiff()
        return
      }
    } catch { /* the insert below still runs; the note appears on the next check */ }
    const { error: err } = await supabase.from('slurry_consumption').insert([{
      rows: [{
        date:            entryDate,
        opening_bal:     parseFloat(form.opening_bal)     || null,
        total_batches:   parseFloat(form.total_batches)   || null,
        closing_bal:     parseFloat(form.closing_bal)     || null,
        slurry_consumed: parseFloat(form.slurry_consumed) || null,
        production:      parseFloat(form.production)      || null,
        diff:            numOrNull(form.diff),
        cumulative_diff: numOrNull(form.cumulative_diff),
        prepared_by:     form.prepared_by,
        qc_lab:          form.qc_lab,
        store_dept:      form.store_dept,
        sanction_by:     form.sanction_by,
        approved_by:     form.approved_by,
        timestamp:       form.timestamp,
      }],
    }])
    setSaving(false)
    if (err) setError(err.message)
    else {
      setSaved(true)
      sharedDraft.suppress()
      deleteSharedDraft('slurry_consumption', entryDate)
      clearFormDraft()
      loadPrevCumDiff()

      // Trigger email notification
      const dedup_key = `consumption:${entryDate}:${uid}`
      const summary = [
        ['Date', entryDate],
        ['Opening Bal.', form.opening_bal || '—'],
        ['Total Batches', form.total_batches || '—'],
        ['Closing Bal.', form.closing_bal || '—'],
        ['Slurry Consumed', form.slurry_consumed || '—'],
        ['Production', form.production || '—'],
        ['Diff', form.diff || '—'],
        ['Cumulative Diff', form.cumulative_diff || '—'],
        ['Prepared By', form.prepared_by || '—'],
        ['Approved By', form.approved_by || '—'],
      ]
      supabase.functions.invoke('send-batch-email', {
        body: {
          kind: 'consumption',
          dedup_key,
          subject: `Slurry Consumption Report - ${fmtDmy(entryDate)}`,
          file_name: `slurry-consumption-${entryDate}.xlsx`,
          summary,
        },
      }).catch(e => console.error('Email trigger failed:', e))
    }
  }

  const fmtV = v => (v === null || v === undefined || v === '') ? '—' : v
  const fmtD = v => {
    if (v === null || v === undefined) return '—'
    const n = parseFloat(v); if (isNaN(n)) return '—'
    return n > 0 ? `+${n.toFixed(0)}` : n.toFixed(0)
  }
  const cls = v => {
    if (v === null || v === undefined) return ''
    const n = parseFloat(v)
    return n > 0 ? 'sc-pos' : n < 0 ? 'sc-neg' : ''
  }

  return (
    <div className="sc-wrapper">
      <ConfirmSaveDialog
        open={confirmOpen}
        onNo={() => setConfirmOpen(false)}
        onYes={() => { setConfirmOpen(false); doSave() }}
      />
      <div className="sc-title-bar">
        <div className="sc-title-main">
          Slurry Consumption Report / <span className="sc-title-hi">स्लरी खपत रिपोर्ट</span>
        </div>
      </div>

      {/* ══ SECTION 1: Entry for the selected date ══ */}
      <div className="sc-section-title">
        Entry / <span className="sc-hi-inline">प्रविष्टि</span>
        <span className="sc-today-badge">{entryDate ? fmtDate(entryDate) : '—'}</span>
      </div>

      <div className="sc-date-bar">
        <label className="sc-date-label">Select Date / <span className="sc-hi-inline">तारीख चुनें</span></label>
        <input
          type="date"
          className="sc-date-input"
          value={entryDate || ''}
          onChange={e => changeEntryDate(e.target.value)}
        />
      </div>

      <SharedStatus date={entryDate} syncInfo={sharedDraft.syncInfo} />

      {locked && (
        <div className="sc-success" style={{ margin: '8px 0' }}>
          🔒 The Slurry Consumption Report for {fmtDmy(entryDate)} is already saved
          {savedInfo.created_at ? ` (on ${fmtSavedAt(savedInfo.created_at)})` : ''}. It cannot be saved again.
          {' '}/ इस तारीख की रिपोर्ट पहले ही सहेजी जा चुकी है, इसे दोबारा सहेजा नहीं जा सकता।
        </div>
      )}

      <fieldset disabled={locked} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <div className="sc-table-scroll">
        <table className="sc-table">
          <thead>{COL_HEADERS}</thead>
          <tbody>
            <tr className="sc-current-row">
              <td className="sc-td-sticky sc-td-date"><strong>{entryDate ? fmtDate(entryDate) : '—'}</strong></td>
              <td><input type="number" className="sc-input-num" placeholder="—" value={form.opening_bal}     onChange={e => set('opening_bal',     e.target.value)} /></td>
              <td><input type="number" className="sc-input-num" placeholder="—" value={form.total_batches}   onChange={e => set('total_batches',   e.target.value)} /></td>
              <td><input type="number" className="sc-input-num" placeholder="—" value={form.closing_bal}     onChange={e => set('closing_bal',     e.target.value)} /></td>
              <td><input type="number" className="sc-input-num" placeholder="—" value={form.slurry_consumed} onChange={e => set('slurry_consumed', e.target.value)} /></td>
              <td><input type="number" className="sc-input-num" placeholder="—" value={form.production}      onChange={e => set('production',      e.target.value)} /></td>
              <td><input type="number" step="any" className="sc-input-num" placeholder="—" value={form.diff} onChange={e => set('diff', e.target.value)} /></td>
              <td><input type="number" step="any" className="sc-input-num" placeholder="—" value={form.cumulative_diff} onChange={e => set('cumulative_diff', e.target.value)} /></td>
              <td><input className="sc-input-text" placeholder="—" value={form.prepared_by} onChange={e => set('prepared_by', e.target.value)} /></td>
              <td><input className="sc-input-text" placeholder="—" value={form.qc_lab}      onChange={e => set('qc_lab',      e.target.value)} /></td>
              <td><input className="sc-input-text" placeholder="—" value={form.store_dept}  onChange={e => set('store_dept',  e.target.value)} /></td>
              <td><input className="sc-input-text" placeholder="—" value={form.sanction_by} onChange={e => set('sanction_by', e.target.value)} /></td>
              <td><input className="sc-input-text" placeholder="—" value={form.approved_by} onChange={e => set('approved_by', e.target.value)} /></td>
              <td className="sc-ts-cell">
                {form.timestamp ? <span className="sc-ts-badge">{form.timestamp}</span> : <span className="sc-ts-empty">—</span>}
              </td>
              <td className="sc-save-cell">
                <button type="button" className="sc-stamp-btn"
                  disabled={!!form.timestamp} onClick={stampTime}>
                  {form.timestamp ? '✓' : '💾'}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      </fieldset>

      <div className="sc-actions">
        {error && <div className="sc-error">Error: {error}</div>}
        {saved  && <div className="sc-success">✓ Saved / सफलतापूर्वक सहेजा गया</div>}
        <button type="button" className="sc-save-btn" disabled={saving || locked} onClick={handleSubmit}>
          {saving ? 'Saving…' : locked ? '🔒 Already Saved / पहले ही सहेजा गया' : 'Save Report / रिपोर्ट सहेजें'}
        </button>
        <button type="button" className="sc-reset-btn" disabled={locked}
          onClick={() => { clearFormDraft(); setSaved(false); setError('') }}>
          Reset / रीसेट
        </button>
      </div>

      {/* ══ SECTION 2: History Viewer ══ */}
      <div className="sc-section-title sc-hist-title">
        View Previous Record / <span className="sc-hi-inline">पिछला रिकॉर्ड देखें</span>
      </div>

      <div className="sc-date-bar">
        <label className="sc-date-label">Select Past Date / <span className="sc-hi-inline">तारीख चुनें</span></label>
        <input
          type="date"
          className="sc-date-input"
          value={histDate}
          max={yesterdayISO()}        /* cannot select today or future */
          onChange={e => setHistDate(e.target.value)}
        />
        {histLoading && <span className="sc-loading">Loading…</span>}
      </div>

      <div className="sc-table-scroll">
        <table className="sc-table">
          <thead>{COL_HEADERS}</thead>
          <tbody>
            <tr className="sc-past-row">
              <td className="sc-td-sticky sc-td-date sc-past-date">
                {histRow ? fmtDate(histRow.date) : fmtDate(histDate)}
              </td>
              <td className="sc-past-val">{histRow ? fmtV(histRow.opening_bal)     : '—'}</td>
              <td className="sc-past-val">{histRow ? fmtV(histRow.total_batches)   : '—'}</td>
              <td className="sc-past-val">{histRow ? fmtV(histRow.closing_bal)     : '—'}</td>
              <td className="sc-past-val">{histRow ? fmtV(histRow.slurry_consumed) : '—'}</td>
              <td className="sc-past-val">{histRow ? fmtV(histRow.production)      : '—'}</td>
              <td className={`sc-calc-cell ${histRow ? cls(histRow.diff) : ''}`}>
                <span className="sc-calc-val">{histRow ? fmtD(histRow.diff) : '—'}</span>
              </td>
              <td className={`sc-calc-cell ${cls(histCum)}`}>
                <span className="sc-calc-val">{histCum !== null ? fmtD(histCum) : '—'}</span>
              </td>
              <td className="sc-past-val">{histRow ? fmtV(histRow.prepared_by) : '—'}</td>
              <td className="sc-past-val">{histRow ? fmtV(histRow.qc_lab)      : '—'}</td>
              <td className="sc-past-val">{histRow ? fmtV(histRow.store_dept)  : '—'}</td>
              <td className="sc-past-val">{histRow ? fmtV(histRow.sanction_by) : '—'}</td>
              <td className="sc-past-val">{histRow ? fmtV(histRow.approved_by) : '—'}</td>
              <td className="sc-past-val">{histRow ? fmtV(histRow.timestamp)   : '—'}</td>
              <td style={{textAlign:'center',color:'#ccc',fontSize:'14px'}}>🔒</td>
            </tr>
            {!histRow && (
              <tr>
                <td colSpan={15} className="sc-no-data">
                  No record found for {fmtDate(histDate)} / इस तारीख का कोई रिकॉर्ड नहीं मिला
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

    </div>
  )
}
