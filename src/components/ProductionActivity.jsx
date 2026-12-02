import React, { useState, useEffect, useRef, useCallback } from 'react'
import { supabase, supabaseReady } from '../supabaseClient'
import { formatDate } from '../utils/formatDate.js'
import { QcRecordView } from './QualityCheck/MyRecords.jsx'
import './QualityCheck/QualityCheck.css'
import './QualityCheck/MyRecords.css'
import { computeDryerTotals } from '../utils/dryerTotals.js'
import DryerFieldHistory from './DryerFieldHistory.jsx'
import BatchOperatorActivity from './BatchOperatorActivity.jsx'
import SlurryOperatorActivity from './SlurryOperatorActivity.jsx'
import { Bags25TotalCell, Bags5010TotalCell, KgTotalCell, TotalsLeadCell } from './DryerTotalCell.jsx'
import './ProductionActivity.css'

// ─── Constants ───────────────────────────────────────────────────────────────
const TIME_SLOTS = [
  '08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00',
  '16:00', '17:00', '18:00', '19:00', '20:00', '21:00', '22:00', '23:00',
  '00:00', '01:00', '02:00', '03:00', '04:00', '05:00', '06:00', '07:00',
]

const TEMP_GROUP_1 = [
  { key: 'temp_inlet',   label: 'Inlet',   hi: 'इनलेट' },
  { key: 'temp_outlet',  label: 'Outlet',  hi: 'आउटलेट' },
  { key: 'temp_actual',  label: 'Actual',  hi: 'वास्तविक' },
]
const TEMP_GROUP_2 = [
  { key: 'temp_fbd1',    label: 'IFBD' },
  { key: 'temp_fbd2',    label: 'FBD' },
  { key: 'temp_chamber', label: 'Chamber', hi: 'चैम्बर' },
]
const TEMP_COLUMNS = [...TEMP_GROUP_1, ...TEMP_GROUP_2]

const OTHER_COLUMNS = [
  { key: 'atomizer_freq',  label: 'Atomizer Freq.',           hi: 'एटमाइज़र फ्रीक्वेंसी' },
  { key: 'feed_fc',        label: 'Feed F.C.',                hi: 'फीड एफ.सी.' },
  { key: 'c_pressure',     label: 'C.Pressure',               hi: 'सी. दबाव' },
  { key: 'pressure',       label: 'Feed Pressure',            hi: 'फीड दबाव' },
  { key: 'pt_temp',        label: 'Pt. Temp',                 hi: 'पीटी. तापमान' },
  { key: 'batch_no',       label: 'Batch No.',                hi: 'बैच नं.' },
  { key: 'bags_per_hr',    label: 'No. of Bag Per Hours(25)', hi: 'बैग प्रति घंटा (25)' },
  { key: 'bag_size_wt',    label: 'Bag Size By Wt.(25)',      hi: 'बैग का वजन (25)' },
  { key: 'bags_per_hr_50', label: 'No. of Bag Per Hours(50/1000)', hi: 'बैग प्रति घंटा (50/1000)' },
  { key: 'bag_size_wt_50', label: 'Bag Size By Wt(50/1000)', hi: 'बैग का वजन (50/1000)' },
  { key: 'kg_per_hr',      label: 'Kg./Hour Production',      hi: 'किग्रा/घंटा' },
  { key: 'colour',         label: 'Colour/Normal/OMRI',       hi: 'रंग/सामान्य' },
  { key: 'id_frequency',   label: 'I.D. Frequency',           hi: 'आईडी फ्रीक्वेंसी' },
  { key: 'remarks',        label: 'Remarks',                  hi: 'टिप्पणी' },
  { key: 'operator_name',  label: 'Operator Name',            hi: 'ऑपरेटर का नाम' },
  { key: 'maintenance',    label: 'Maintenance',              hi: 'रखरखाव' },
  { key: 'timestamp',      label: 'Timestamp',                hi: 'समय टिकट' },
]

const DRYER_LABEL  = { new: 'New Dryer', old: 'Old Dryer' }
const EXPIRY_MS    = 36 * 60 * 60 * 1000
const UNSAVED_MS   = 12 * 60 * 60 * 1000
const QC_TAB_LABEL = { rm: 'Raw Material', ip: 'In-Process', fg: 'Finished Goods' }
const GRADE_LABELS = {
  export: 'UPL Export Grade', omri: 'UPL OMRI Grade', colour: 'Colour',
  sumitomo: 'SUMITOMO', hemani_v: 'HEMANI UNIT V',
  lohiya: 'LOHIYA', adama: 'ADAMA', biostadt: 'BIOSTADT',
  sanaca: 'Sanaca Dubai', villacrop: 'Villa Crop', yellowstone: 'CropSure',
  pratasha: 'Pratasha', haychem: 'Haychem', farmalinx: 'Farmalinx',
  mcdonald: 'McDonald', iffco: 'IFFCO',
}
function gradeLabel(g) { return GRADE_LABELS[g] || (g && g !== 'normal' ? g : 'Normal') }

// ─── Shared helpers ───────────────────────────────────────────────────────────
function isActive(row) {
  if (!row?.last_saved_at) return false
  return Date.now() - new Date(row.last_saved_at).getTime() < EXPIRY_MS
}

function stamp12hr(d = new Date()) {
  return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true })
}

function formatRemaining(ms) {
  if (ms <= 0) return 'Expired'
  const totalMin = Math.floor(ms / 60000)
  const h = Math.floor(totalMin / 60)
  const m = totalMin % 60
  if (h === 0 && m === 0) return 'Expiring soon'
  if (h === 0) return `${m}m left`
  return `${h}h ${m}m left`
}

const cellVal = v => (v !== undefined && v !== null && v !== '' ? v : '—')

// ─── Dryer helpers ────────────────────────────────────────────────────────────
function groupHeader(g) {
  return [DRYER_LABEL[g.dryerType] || g.dryerType, formatDate(g.date)].filter(Boolean).join(' — ')
}

const MAINT_OPTS = [
  ['shifter_screen', 'Shifter-Screen Cleaning'],
  ['atomizer_water', 'Running the Atomizer on Water'],
]

function renderMaintenanceCell(m) {
  if (typeof m === 'string') { try { m = JSON.parse(m) } catch { return '—' } }
  if (!m || typeof m !== 'object') return '—'
  const lines = []
  MAINT_OPTS.forEach(([k, label]) => {
    const iso = m[k]
    if (iso) {
      const t = new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true })
      lines.push(`${label} — ${t}`)
    }
  })
  if (!lines.length) return '—'
  return <span style={{ whiteSpace: 'pre-line', fontSize: '10px' }}>{lines.join('\n')}</span>
}

function groupRows(rows) {
  const groups = new Map()
  rows.filter(isActive).forEach(r => {
    const key = `${r.dryer_type}|${r.log_date}`
    if (!groups.has(key)) {
      groups.set(key, { dryerType: r.dryer_type, date: r.log_date, hours: {}, batchNo: '', shift: '', lastSavedAt: null })
    }
    const g = groups.get(key)
    const existing = g.hours[r.hour]
    if (!existing || new Date(r.last_saved_at) > new Date(existing.last_saved_at)) {
      g.hours[r.hour] = { ...r.values, hour: r.hour, last_saved_at: r.last_saved_at }
    }
    if (!g.batchNo && r.values?.batch_no) g.batchNo = r.values.batch_no
    if (!g.shift   && r.shift)           g.shift   = r.shift
    if (!g.lastSavedAt || new Date(r.last_saved_at) > new Date(g.lastSavedAt)) g.lastSavedAt = r.last_saved_at
  })
  return Array.from(groups.values()).sort((a, b) => a.dryerType.localeCompare(b.dryerType))
}

// ─── Dryer components ─────────────────────────────────────────────────────────
function ActivityTable({ group }) {
  const presentHours = TIME_SLOTS.filter(h => group.hours[h])
  if (!presentHours.length) {
    return <div className="pa-empty-hours">No hours shared yet. / अभी तक कोई घंटा साझा नहीं किया गया।</div>
  }
  const kgIdx = OTHER_COLUMNS.findIndex(c => c.key === 'kg_per_hr')
  let kgSum = 0, kgAny = false
  presentHours.forEach(h => {
    const n = parseFloat(group.hours[h]?.kg_per_hr)
    if (!isNaN(n)) { kgSum += n; kgAny = true }
  })
  const kgTotal = kgAny ? String(Math.round(kgSum * 1000) / 1000) : ''
  const bagTotals = computeDryerTotals(presentHours.map(h => group.hours[h]))
  const bags25Idx = OTHER_COLUMNS.findIndex(c => c.key === 'bags_per_hr')
  return (
    <div className="pa-table-scroll">
      <table className="pa-table">
        <colgroup>
          <col className="pa-col-time" />
          {TEMP_COLUMNS.map(c => <col key={c.key} className="pa-col-temp" />)}
          {OTHER_COLUMNS.map(c => <col key={c.key} className="pa-col-other" />)}
        </colgroup>
        <thead>
          <tr className="pa-head-r1">
            <th className="pa-th-time" rowSpan={2}>Time<br /><span className="pa-th-hi">समय</span></th>
            <th className="pa-th-group" colSpan={TEMP_GROUP_1.length}>Temperature Deg. Cent.<br /><span className="pa-th-hi">तापमान (°C)</span></th>
            <th className="pa-th-group" colSpan={TEMP_GROUP_2.length}>Temperature Deg. Cent.<br /><span className="pa-th-hi">तापमान (°C)</span></th>
            {OTHER_COLUMNS.map(c => (
              <th key={c.key} rowSpan={2}>{c.label}{c.hi ? <><br /><span className="pa-th-hi">{c.hi}</span></> : null}</th>
            ))}
          </tr>
          <tr className="pa-head-r2">
            {TEMP_COLUMNS.map(c => (
              <th key={c.key}>{c.label}{c.hi ? <><br /><span className="pa-th-hi">{c.hi}</span></> : null}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {presentHours.map(h => {
            const v = group.hours[h] || {}
            return (
              <tr key={h}>
                <td className="pa-td-time">{h}</td>
                {TEMP_COLUMNS.map(c => (
                  <td key={c.key}>{cellVal(v[c.key])}</td>
                ))}
                {OTHER_COLUMNS.map((c, ci) => {
                  if (c.key === 'maintenance') return <td key={c.key}>{renderMaintenanceCell(v.maintenance)}</td>
                  if (c.key === 'bags_per_hr') return (
                    <td key={c.key}>
                      {cellVal(v[c.key])}
                      <DryerFieldHistory row={v} field={c.key} />
                    </td>
                  )
                  if (c.key === 'kg_per_hr') return (
                    <td key={c.key}>
                      {cellVal(v[c.key])}
                      <DryerFieldHistory row={v} field={c.key} />
                    </td>
                  )
                  return (
                    <td key={c.key}>
                      {cellVal(v[c.key])}
                      {v[`${c.key}_history`] && <DryerFieldHistory row={v} field={c.key} />}
                    </td>
                  )
                })}
              </tr>
            )
          })}
          <tr className="pa-totals-row">
            <td className="pa-td-time pa-totals-label">Totals</td>
            {TEMP_COLUMNS.map(c => <td key={c.key} />)}
            {OTHER_COLUMNS.map((c, ci) => {
              if (c.key === 'bags_per_hr') return <td key={c.key}><Bags25TotalCell totals={bagTotals} /></td>
              if (c.key === 'bags_per_hr_50') return <td key={c.key}><Bags5010TotalCell totals={bagTotals} /></td>
              if (c.key === 'kg_per_hr') return <td key={c.key}><KgTotalCell total={kgTotal} /></td>
              if (ci === 0) return <td key={c.key}><TotalsLeadCell /></td>
              return <td key={c.key} />
            })}
          </tr>
        </tbody>
      </table>
    </div>
  )
}

function DryerGroupCard({ g }) {
  const [open, setOpen] = useState(false)
  const submittedAt = g.lastSavedAt ? new Date(g.lastSavedAt) : null
  const remainingMs = submittedAt ? EXPIRY_MS - (Date.now() - submittedAt.getTime()) : 0
  return (
    <div className={`pa-group pa-group-${g.dryerType}`}>
      <div className="pa-group-header" style={{ cursor: 'pointer' }} onClick={() => setOpen(o => !o)}>
        <span className="pa-group-title">
          <span className="pa-group-icon" aria-hidden="true">🌡️</span>
          {groupHeader(g)}
        </span>
        <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span className="pa-24h-pill">🕐 Showing lasts upto 36 hours only</span>
          <span style={{ fontSize: '0.85rem', color: '#555' }}>{open ? '▼' : '▶'}</span>
        </span>
      </div>
      {open && (
        <>
          <div className="pa-group-meta">
            <span className="pa-meta-item"><span className="pa-meta-k">Batch No.</span><span className="pa-meta-v">{cellVal(g.batchNo)}</span></span>
            <span className="pa-meta-item"><span className="pa-meta-k">Shift</span><span className="pa-meta-v">{cellVal(g.shift)}</span></span>
            <span className="pa-meta-item"><span className="pa-meta-k">Submitted</span><span className="pa-meta-v">{submittedAt ? stamp12hr(submittedAt) : '—'}</span></span>
            <span className="pa-meta-item">
              <span className="pa-meta-k">Remaining</span>
              <span className={`pa-meta-v pa-meta-remaining${remainingMs < 60 * 60 * 1000 ? ' pa-meta-remaining-low' : ''}`}>{formatRemaining(remainingMs)}</span>
            </span>
          </div>
          <ActivityTable group={g} />
        </>
      )}
    </div>
  )
}

// ─── BlockTitle ───────────────────────────────────────────────────────────────
function BlockTitle({ open, onClick, children }) {
  return (
    <h2 className="pa-block-title">
      <button type="button" className="pa-block-toggle" onClick={onClick} aria-expanded={open}>
        <span className="pa-block-caret" aria-hidden="true">{open ? '▼' : '▶'}</span>
        <span className="pa-block-name">{children}</span>
        <span className="pa-block-hint">{open ? 'Click to hide' : 'Click to view last 36 hours'}</span>
      </button>
    </h2>
  )
}

// ─── QC Activity card ─────────────────────────────────────────────────────────
// Renders one qc_activity_live row. Full QcRecordView for both saved and
// unsaved — the values blob is updated in real time as the operator types.
function QcActivityCard({ row }) {
  const [open, setOpen] = useState(false)
  const v        = row.values || {}
  const isSaved  = !!row.saved
  const updatedAt = row.updated_at ? new Date(row.updated_at) : null
  const savedAt   = row.saved_at   ? new Date(row.saved_at)   : null

  const expiresAt = isSaved
    ? (savedAt ? savedAt.getTime() + EXPIRY_MS : 0)
    : (updatedAt ? updatedAt.getTime() + UNSAVED_MS : 0)
  const remainingMs = expiresAt - Date.now()

  const tabLabel = QC_TAB_LABEL[row.tab] || row.tab
  const header = [
    `Quality Control — ${tabLabel}`,
    v.batch_no  ? `Batch ${v.batch_no}` : null,
    v.date      ? formatDate(v.date)    : null,
    row.tab === 'fg' && v.dryer ? `Dryer ${v.dryer}` : null,
    row.tab === 'fg' ? gradeLabel(v.grade || row.grade) : null,
  ].filter(Boolean).join(' — ')

  return (
    <div className="pa-group pa-group-qc">
      <div className="pa-group-header" style={{ cursor: 'pointer' }} onClick={() => setOpen(o => !o)}>
        <span className="pa-group-title">
          <span className="pa-group-icon" aria-hidden="true">🧪</span>
          {header}
        </span>
        <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span className="pa-24h-pill">
            {isSaved ? '✅ Saved — shows for 36 hours' : '✏️ Being entered — live, not saved yet'}
          </span>
          <span style={{ fontSize: '0.85rem', color: '#555' }}>{open ? '▼' : '▶'}</span>
        </span>
      </div>

      {open && (
        <>
          <div className="pa-group-meta">
            <span className="pa-meta-item">
              <span className="pa-meta-k">Status</span>
              <span className="pa-meta-v">{isSaved ? 'Saved' : 'Live (not saved)'}</span>
            </span>
            <span className="pa-meta-item">
              <span className="pa-meta-k">{isSaved ? 'Saved at' : 'Last update'}</span>
              <span className="pa-meta-v">
                {isSaved ? (savedAt ? stamp12hr(savedAt) : '—') : (updatedAt ? stamp12hr(updatedAt) : '—')}
              </span>
            </span>
            <span className="pa-meta-item">
              <span className="pa-meta-k">Remaining</span>
              <span className={`pa-meta-v pa-meta-remaining${remainingMs < 60 * 60 * 1000 ? ' pa-meta-remaining-low' : ''}`}>
                {formatRemaining(remainingMs)}
              </span>
            </span>
          </div>
          <QcRecordView record={{
            id:         row.id,
            tab:        row.tab,
            tested_by:  v.tested_by || null,
            values:     v,
            created_at: row.saved_at || row.updated_at,
          }} />
        </>
      )}
    </div>
  )
}

// ─── Main component ───────────────────────────────────────────────────────────
export default function ProductionActivity() {
  const [rows,    setRows]    = useState([])
  const [qcRows,  setQcRows]  = useState([])
  const [loading, setLoading] = useState(true)
  const [error,   setError]   = useState('')
  const [lastUpdated, setLastUpdated] = useState(null)
  const [, setTick] = useState(0)
  const channelRef = useRef(null)
  const [open, setOpen] = useState({ dryer: false, qc: false, bo: false, so: false })
  const toggle = key => setOpen(o => ({ ...o, [key]: !o[key] }))

  const fetchRows = useCallback(async () => {
    if (!supabaseReady || !supabase) {
      setError('Supabase not configured.')
      setLoading(false)
      return
    }
    const cutoff    = new Date(Date.now() - EXPIRY_MS).toISOString()
    const cutoffQc  = new Date(Date.now() - UNSAVED_MS).toISOString()

    // For QC: fetch last 3 calendar days by the `date` field so clock-skew
    // between browser and Supabase never hides today's saved batches.
    // Also fetch any unsaved (live) rows updated in the last 12 h by timestamp.
    const qcDateCutoff = (() => {
      const d = new Date()
      d.setDate(d.getDate() - 2)
      return d.toISOString().slice(0, 10)   // yyyy-mm-dd, 2 days ago
    })()

    const [dryerRes, qcRes] = await Promise.all([
      supabase
        .from('dryer_hourly_draft')
        .select('dryer_type, log_date, hour, shift, values, operator, last_saved_at')
        .gt('last_saved_at', cutoff)
        .order('log_date', { ascending: false }),
      supabase
        .from('qc_activity_live')
        .select('id, uid, tab, batch_no, date, dryer, grade, values, saved, saved_at, updated_at')
        .or(`date.gte.${qcDateCutoff},updated_at.gt.${cutoffQc}`)
        .order('updated_at', { ascending: false }),
    ])

    if (dryerRes.error) {
      setError(dryerRes.error.message)
    } else {
      setError('')
      setRows(dryerRes.data || [])
    }

    if (!qcRes.error) {
      // For saved rows: keep them as long as saved_at is within 36h OR date is
      // within last 2 days (handles clock-skew between browser and server).
      // For unsaved rows: keep only if updated within 12h by browser clock.
      const now = Date.now()
      const active = (qcRes.data || []).filter(r => {
        if (r.saved) {
          // Accept if date is recent (clock-skew safe) OR saved_at is within 36h
          const dateOk = r.date && r.date >= qcDateCutoff
          const timeOk = r.saved_at
            ? now - new Date(r.saved_at).getTime() < EXPIRY_MS
            : r.updated_at ? now - new Date(r.updated_at).getTime() < EXPIRY_MS : false
          return dateOk || timeOk
        } else {
          return now - new Date(r.updated_at).getTime() < UNSAVED_MS
        }
      })

      // Deduplication: per (tab, batch_no, date, dryer) keep ONE row.
      // Priority: saved=true beats saved=false; among equals keep newest updated_at.
      const dedupMap = new Map()
      active.forEach(r => {
        const key = `${r.tab}|${String(r.batch_no||'').trim()}|${String(r.date||'').trim()}|${String(r.dryer||'').trim()}`
        const existing = dedupMap.get(key)
        if (!existing) { dedupMap.set(key, r); return }
        // saved beats unsaved
        if (r.saved && !existing.saved) { dedupMap.set(key, r); return }
        if (!r.saved && existing.saved) return
        // both same saved state: keep newer updated_at
        if (new Date(r.updated_at) > new Date(existing.updated_at)) dedupMap.set(key, r)
      })

      setQcRows(Array.from(dedupMap.values()))
    }

    setLastUpdated(new Date())
    setLoading(false)
  }, [])

  useEffect(() => {
    fetchRows()
    if (!supabaseReady || !supabase) return

    const channel = supabase
      .channel('production_activity')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'dryer_hourly_draft' }, () => fetchRows())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'qc_activity_live'   }, () => fetchRows())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'operator_shared_draft'       }, () => fetchRows())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'slurry_operator_job_cards'   }, () => fetchRows())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'slurry_operator_motor_amp'   }, () => fetchRows())
      .subscribe()
    channelRef.current = channel

    const timer = setInterval(() => { setTick(t => t + 1); fetchRows() }, 60 * 1000)
    return () => {
      clearInterval(timer)
      if (channelRef.current) supabase.removeChannel(channelRef.current)
      channelRef.current = null
    }
  }, [fetchRows])

  const groups   = groupRows(rows)
  // Sort QC rows: unsaved (being entered) first, then saved; within each group newest first
  const qcSorted = [...qcRows].sort((a, b) => {
    if (a.saved !== b.saved) return a.saved ? 1 : -1
    return new Date(b.updated_at) - new Date(a.updated_at)
  })

  return (
    <div className="pa-wrapper">
      {/* ── Header ── */}
      <div className="pa-header">
        <div className="pa-header-left">
          <span className="pa-header-icon" aria-hidden="true">📊</span>
          <div>
            <div className="pa-title">Activity</div>
            <div className="pa-subtitle">
              Live records from Dryer Operator, Quality Control, Batch Operator and Slurry Operator — View only{' '}
              <span className="pa-subtitle-hi">| केवल पढ़ने के लिए</span>
            </div>
          </div>
        </div>
        <div className="pa-header-right">
          <div className="pa-live">
            <span className="pa-live-dot" aria-hidden="true" />
            <div className="pa-live-text">
              <div className="pa-live-title">Live Updates</div>
              <div className="pa-live-sub">
                {lastUpdated ? `Last updated: ${stamp12hr(lastUpdated)}` : 'Connecting…'}
              </div>
            </div>
          </div>
        </div>
      </div>

      {loading && <div className="pa-status">Loading…</div>}
      {error   && <div className="pa-error">Error: {error}</div>}

      {/* ── Block 1: Dryer ── */}
      <section className="pa-block pa-block-dryer">
        <BlockTitle open={open.dryer} onClick={() => toggle('dryer')}>Dryer Operator Record</BlockTitle>
        {open.dryer && !loading && !error && groups.length === 0 && (
          <div className="pa-status">No active Dryer Operator entries in the last 36 hours.</div>
        )}
        {open.dryer && groups.map(g => (
          <DryerGroupCard key={`${g.dryerType}|${g.date}`} g={g} />
        ))}
      </section>

      {/* ── Block 2: Quality Control ── */}
      <section className="pa-block pa-block-qc">
        <BlockTitle open={open.qc} onClick={() => toggle('qc')}>Quality Control Record</BlockTitle>
        {open.qc && !loading && !error && qcSorted.length === 0 && (
          <div className="pa-status">No active Quality Control entries in the last 36 hours.</div>
        )}
        {open.qc && qcSorted.map(r => (
          <QcActivityCard key={r.id} row={r} />
        ))}
      </section>

      {/* ── Block 3: Batch Operator ── */}
      <section className="pa-block pa-block-bo">
        <BlockTitle open={open.bo} onClick={() => toggle('bo')}>Batch Operator Record</BlockTitle>
        {open.bo && <BatchOperatorActivity />}
      </section>

      {/* ── Block 4: Slurry Operator ── */}
      <section className="pa-block pa-block-bo">
        <BlockTitle open={open.so} onClick={() => toggle('so')}>Slurry Operator Record</BlockTitle>
        {open.so && <SlurryOperatorActivity />}
      </section>
    </div>
  )
}
