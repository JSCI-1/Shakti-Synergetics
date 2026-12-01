import React, { useState, useEffect, useRef, useCallback } from 'react'
import { supabase, supabaseReady } from '../supabaseClient'
import { formatDate } from '../utils/formatDate.js'
import { evaluate } from '../utils/qualityUtils.js'
import { QcRecordView } from './QualityCheck/MyRecords.jsx'
import './QualityCheck/QualityCheck.css'
import './QualityCheck/MyRecords.css'
import { computeDryerTotals } from '../utils/dryerTotals.js'
import DryerFieldHistory from './DryerFieldHistory.jsx'
import BatchOperatorActivity from './BatchOperatorActivity.jsx'
import { Bags25TotalCell, Bags5010TotalCell, KgTotalCell, TotalsLeadCell } from './DryerTotalCell.jsx'
import './ProductionActivity.css'

// Chronological hour order, matching DryerSection TIME_SLOTS (08:00 → 07:00).
const TIME_SLOTS = [
  '08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00',
  '16:00', '17:00', '18:00', '19:00', '20:00', '21:00', '22:00', '23:00',
  '00:00', '01:00', '02:00', '03:00', '04:00', '05:00', '06:00', '07:00',
]

// Column definitions mirror the Dryer Operator hourly log table EXACTLY:
// two "Temperature Deg. Cent." groups (Inlet/Outlet/Actual and IFBD/FBD/Chamber),
// then the remaining columns in the same order, with the same bilingual labels.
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
  { key: 'atomizer_freq', label: 'Atomizer Freq.',      hi: 'एटमाइज़र फ्रीक्वेंसी' },
  { key: 'feed_fc',       label: 'Feed F.C.',           hi: 'फीड एफ.सी.' },
  { key: 'c_pressure',    label: 'C.Pressure',          hi: 'सी. दबाव' },
  { key: 'pressure',      label: 'Feed Pressure',       hi: 'फीड दबाव' },
  { key: 'pt_temp',       label: 'Pt. Temp',            hi: 'पीटी. तापमान' },
  { key: 'batch_no',      label: 'Batch No.',           hi: 'बैच नं.' },
  { key: 'bags_per_hr',   label: 'No. of Bag Per Hours(25)', hi: 'बैग प्रति घंटा (25)' },
  { key: 'bag_size_wt',   label: 'Bag Size By Wt.(25)',      hi: 'बैग का वजन (25)' },
  { key: 'bags_per_hr_50', label: 'No. of Bag Per Hours(50/1000)', hi: 'बैग प्रति घंटा (50/1000)' },
  { key: 'bag_size_wt_50', label: 'Bag Size By Wt(50/1000)',       hi: 'बैग का वजन (50/1000)' },
  { key: 'kg_per_hr',     label: 'Kg./Hour Production', hi: 'किग्रा/घंटा' },
  { key: 'colour',        label: 'Colour/Normal/OMRI',  hi: 'रंग/सामान्य' },
  { key: 'id_frequency',  label: 'I.D. Frequency',      hi: 'आईडी फ्रीक्वेंसी' },
  { key: 'remarks',       label: 'Remarks',             hi: 'टिप्पणी' },
  { key: 'operator_name', label: 'Operator Name',       hi: 'ऑपरेटर का नाम' },
  { key: 'maintenance',   label: 'Maintenance',         hi: 'रखरखाव' },
  { key: 'timestamp',     label: 'Timestamp',           hi: 'समय टिकट' },
]

const DRYER_LABEL = { new: 'New Dryer', old: 'Old Dryer' }
const EXPIRY_MS = 36 * 60 * 60 * 1000   // entries stay live for 36 hours from their last save

function isActive(row) {
  if (!row?.last_saved_at) return false
  return Date.now() - new Date(row.last_saved_at).getTime() < EXPIRY_MS
}

function stamp12hr(d = new Date()) {
  return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true })
}

// Format a remaining-ms duration as "Xh Ym left" (or "Expiring soon").
function formatRemaining(ms) {
  if (ms <= 0) return 'Expired'
  const totalMin = Math.floor(ms / 60000)
  const h = Math.floor(totalMin / 60)
  const m = totalMin % 60
  if (h === 0 && m === 0) return 'Expiring soon'
  if (h === 0) return `${m}m left`
  return `${h}h ${m}m left`
}

// Group non-expired rows by dryer_type → log_date, keeping each hour's
// latest values. Returns an array of { dryerType, date, hours }.
function groupRows(rows) {
  const groups = new Map()  // key: `${dryer_type}|${log_date}`
  rows.filter(isActive).forEach(r => {
    const key = `${r.dryer_type}|${r.log_date}`
    if (!groups.has(key)) {
      groups.set(key, {
        dryerType: r.dryer_type,
        date: r.log_date,
        hours: {},
        lastSavedAt: r.last_saved_at,   // most recent submission in this group
        batchNo: '',
        shift: '',
      })
    }
    const g = groups.get(key)
    // Store values + the row's own last_saved_at so the Timestamp column can
    // render the precise per-row save time (ISO, seconds precision) rather than
    // the values.timestamp string (HH:MM only, same for bulk-saved rows).
    //
    // IMPORTANT: for a given hour there can be more than one row (e.g. a Day and
    // a Night shift row for the same hour, or a re-saved/edited row). The query
    // is ordered only by log_date, so row arrival order does NOT guarantee the
    // newest one is processed last. Keep the MOST RECENTLY SAVED row per hour
    // (by last_saved_at) so an EDIT (which bumps last_saved_at) always wins and
    // its new value is shown — not an older, unedited duplicate.
    const rSavedMs = r.last_saved_at ? new Date(r.last_saved_at).getTime() : 0
    const existingHour = g.hours[r.hour]
    const existingMs = existingHour && existingHour._last_saved_at
      ? new Date(existingHour._last_saved_at).getTime()
      : -1
    if (!existingHour || rSavedMs >= existingMs) {
      g.hours[r.hour] = { ...(r.values || {}), _last_saved_at: r.last_saved_at }
    }
    // Track the newest submission timestamp across all hours in this group
    if (r.last_saved_at && (!g.lastSavedAt || new Date(r.last_saved_at) > new Date(g.lastSavedAt))) {
      g.lastSavedAt = r.last_saved_at
    }
    // Batch No.: show the value from the MOST RECENTLY SAVED hour (by
    // last_saved_at), so the group header reflects the latest batch — not an
    // arbitrary row's value (rows arrive in no guaranteed order). Only a
    // non-empty batch overrides, and only when its save time is newer.
    if (r.values?.batch_no) {
      const rSaved = r.last_saved_at ? new Date(r.last_saved_at).getTime() : 0
      if (g._batchSavedAt === undefined || rSaved >= g._batchSavedAt) {
        g.batchNo = r.values.batch_no
        g._batchSavedAt = rSaved
      }
    }
    // Shift: likewise take the most-recently-saved hour's shift.
    if (r.shift) {
      const rSaved2 = r.last_saved_at ? new Date(r.last_saved_at).getTime() : 0
      if (g._shiftSavedAt === undefined || rSaved2 >= g._shiftSavedAt) {
        g.shift = r.shift
        g._shiftSavedAt = rSaved2
      }
    }
  })

  return Array.from(groups.values()).sort((a, b) => {
    // Newest date first, then New before Old
    if (a.date !== b.date) return a.date < b.date ? 1 : -1
    return a.dryerType.localeCompare(b.dryerType)
  })
}

// Header: dryer label + date only (dd/mm/yy).
function groupHeader(g) {
  return [DRYER_LABEL[g.dryerType] || g.dryerType, formatDate(g.date)]
    .filter(Boolean)
    .join(' — ')
}

const cellVal = v => (v !== undefined && v !== null && v !== '' ? v : '—')

// Maintenance option labels (match the website row.maintenance object keys).
const MAINT_OPTS = [
  ['shifter_screen', 'Shifter-Screen Cleaning'],
  ['atomizer_water', 'Running the Atomizer on Water'],
]

// Render the Maintenance cell: each SELECTED option (non-empty ISO) on its own
// line with its recorded time (IST hh:mm:ss AM/PM). '—' when nothing selected.
function renderMaintenanceCell(m) {
  if (typeof m === 'string') {
    try { m = JSON.parse(m) } catch { return '—' }
  }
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
  return (
    <span style={{ whiteSpace: 'pre-line', fontSize: '10px' }}>{lines.join('\n')}</span>
  )
}

function ActivityTable({ group }) {
  // Only render hours that actually have a shared entry, in chronological order.
  const presentHours = TIME_SLOTS.filter(h => group.hours[h])
  if (!presentHours.length) {
    return <div className="pa-empty-hours">No hours shared yet. / अभी तक कोई घंटा साझा नहीं किया गया।</div>
  }
  // Total Kg./Hour Production over the shared hours (same rule as the Dryer form)
  const kgIdx = OTHER_COLUMNS.findIndex(c => c.key === 'kg_per_hr')
  let kgSum = 0, kgAny = false
  presentHours.forEach(h => {
    const n = parseFloat(group.hours[h]?.kg_per_hr)
    if (!isNaN(n)) { kgSum += n; kgAny = true }
  })
  const kgTotal = kgAny ? String(Math.round(kgSum * 1000) / 1000) : ''
  // Bag-count totals over the shared hours (25, and 50/1000 total + 50 / 1000 split)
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
          {/* Row 1 — grouped headers (mirrors the Dryer Operator table) */}
          <tr className="pa-head-r1">
            <th className="pa-th-time" rowSpan={2}>Time<br /><span className="pa-th-hi">समय</span></th>
            <th className="pa-th-group" colSpan={TEMP_GROUP_1.length}>
              Temperature Deg. Cent.<br /><span className="pa-th-hi">तापमान (°C)</span>
            </th>
            <th className="pa-th-group" colSpan={TEMP_GROUP_2.length}>
              Temperature Deg. Cent.<br /><span className="pa-th-hi">तापमान (°C)</span>
            </th>
            {OTHER_COLUMNS.map(c => (
              <th key={c.key} rowSpan={2}>
                {c.label}{c.hi ? <><br /><span className="pa-th-hi">{c.hi}</span></> : null}
              </th>
            ))}
          </tr>
          {/* Row 2 — temperature sub-columns */}
          <tr className="pa-head-r2">
            {TEMP_COLUMNS.map(c => (
              <th key={c.key} className="pa-th-sub">
                {c.label}{c.hi ? <><br /><span className="pa-th-hi">{c.hi}</span></> : null}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {presentHours.map(h => {
            const v = group.hours[h] || {}
            // Use the per-row ISO last_saved_at for Timestamp (has seconds precision).
            // Falls back to the stored values.timestamp string if somehow absent.
            const rowTs = v._last_saved_at
              ? new Date(v._last_saved_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true })
              : (v.timestamp || null)
            return (
              <tr key={h}>
                <td className="pa-td-time">{h}</td>
                {TEMP_COLUMNS.map(c => {
                  const caution = v.__cautions?.[c.key]
                  const val = cellVal(v[c.key])
                  return (
                    <td key={c.key}>
                      {caution
                        ? <span className="pa-cell-caution" title={caution === 'high' ? '⚠ Value is greater than the limit' : '⚠ Value is smaller than the limit'}>{val}</span>
                        : val}
                      {/* previous values + their times, as on the Dryer entry form */}
                      <DryerFieldHistory row={v} field={c.key} />
                    </td>
                  )
                })}
                {OTHER_COLUMNS.map(c => {
                  const caution = v.__cautions?.[c.key]
                  const raw = c.key === 'maintenance'
                    ? renderMaintenanceCell(v[c.key])
                    : c.key === 'timestamp'
                      ? (rowTs || '—')
                      : cellVal(v[c.key])
                  return (
                    <td key={c.key}>
                      {caution
                        ? <span className="pa-cell-caution" title={caution === 'high' ? '⚠ Value is greater than the limit' : '⚠ Value is smaller than the limit'}>{raw}</span>
                        : raw}
                      {c.key !== 'timestamp' && c.key !== 'operator_name' && (
                        <DryerFieldHistory row={v} field={c.key} />
                      )}
                    </td>
                  )
                })}
              </tr>
            )
          })}
        </tbody>
        {kgIdx !== -1 && (
          <tfoot>
            <tr className="pa-kg-total-row">
              <TotalsLeadCell colSpan={1 + TEMP_COLUMNS.length + bags25Idx} />
              {/* each total spans its column + the empty column beside it */}
              <Bags25TotalCell totals={bagTotals} />
              <Bags5010TotalCell totals={bagTotals} />
              <KgTotalCell value={kgTotal} />
              {OTHER_COLUMNS.length - kgIdx - 2 > 0 && (
                <td colSpan={OTHER_COLUMNS.length - kgIdx - 2} />
              )}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  )
}

// ── Original summary card for qc_activity_draft rows ─────────────────────────
// These rows only carry a summary (batch, dryer, moisture, sieve, susp).
// Restored exactly as it worked before the live-feed changes.
const GRADE_LABEL = { normal: 'Normal', export: 'UPL Export', omri: 'UPL OMRI', colour: 'Colour' }

function StatusTag({ status }) {
  if (status === 'PASS') return <span className="qc-upl-pass">Pass</span>
  if (status === 'FAIL') return <span className="qc-upl-fail">Fail</span>
  return <span className="qc-upl-na">—</span>
}

function SieveLogTable({ title, log }) {
  if (!log || !log.length) return null
  return (
    <div className="pa-qc-sieve">
      <div className="pa-qc-sieve-title">{title}</div>
      <div className="pa-table-scroll">
        <table className="pa-qc-sieve-table">
          <thead>
            <tr><th>#</th><th>Micron</th><th>Result</th><th>Status</th><th>Sample Time</th><th>Bag No.</th><th>Time</th></tr>
          </thead>
          <tbody>
            {log.map((e, i) => (
              <tr key={i}>
                <td>{i + 1}</td>
                <td>{e.targetLabel || '—'}</td>
                <td>{e.result ?? '—'}</td>
                <td><StatusTag status={e.status} /></td>
                <td>{e.sampleTime || '—'}</td>
                <td>{e.bagNo || '—'}</td>
                <td>{e.time || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function moistureStatus(grade, e) {
  if (grade !== 'export' && grade !== 'omri') return null
  return evaluate(e && e.result, { type: 'range', min: 1.5, max: grade === 'omri' ? 2.3 : 2.2 })
    || (e && (e.status === 'PASS' || e.status === 'FAIL') ? e.status : null)
}

function MoistureLogTable({ title, log, grade }) {
  if (!log || !log.length) return null
  const showStatus = grade === 'export' || grade === 'omri'
  return (
    <div className="pa-qc-sieve">
      <div className="pa-qc-sieve-title">{title}</div>
      <div className="pa-table-scroll">
        <table className="pa-qc-sieve-table">
          <thead>
            <tr><th>#</th><th>Result</th>{showStatus && <th>Status</th>}<th>Sample Time</th><th>Bag No.</th><th>Time</th></tr>
          </thead>
          <tbody>
            {log.map((e, i) => (
              <tr key={i}>
                <td>{i + 1}</td>
                <td>{e.result ?? '—'}</td>
                {showStatus && <td><StatusTag status={moistureStatus(grade, e)} /></td>}
                <td>{e.sampleTime || '—'}</td>
                <td>{e.bagNo || '—'}</td>
                <td>{e.time || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function QcCard({ row }) {
  const [open, setOpen] = useState(false)
  const header = [
    'Quality Control — Finished Goods',
    row.dryer,
    GRADE_LABEL[row.grade] || row.grade,
    formatDate(row.log_date),
  ].filter(Boolean).join(' — ')
  const wet   = row.wet_sieve_log  || []
  const dry   = row.dry_sieve_log  || []
  const moist = row.moisture_log   || []
  const wentLiveAt  = row.went_live_at  ? new Date(row.went_live_at)  : null
  const remainingMs = row.last_saved_at
    ? EXPIRY_MS - (Date.now() - new Date(row.last_saved_at).getTime())
    : 0
  return (
    <div className="pa-group pa-group-qc">
      <div className="pa-group-header" style={{ cursor: 'pointer' }} onClick={() => setOpen(o => !o)}>
        <span className="pa-group-title">
          <span className="pa-group-icon" aria-hidden="true">🧪</span>
          {header}
        </span>
        <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span className="pa-24h-pill">🕐 Showing lasts upto 36 hours only</span>
          <span style={{ fontSize: '0.85rem', color: '#555' }}>{open ? '▼' : '▶'}</span>
        </span>
      </div>
      {open && (
        <>
          <div className="pa-group-meta">
            <span className="pa-meta-item">
              <span className="pa-meta-k">Status</span>
              <span className="pa-meta-v">Saved</span>
            </span>
            <span className="pa-meta-item">
              <span className="pa-meta-k">Went live</span>
              <span className="pa-meta-v">{wentLiveAt ? stamp12hr(wentLiveAt) : '—'}</span>
            </span>
            <span className="pa-meta-item">
              <span className="pa-meta-k">Remaining</span>
              <span className={`pa-meta-v pa-meta-remaining${remainingMs < 60 * 60 * 1000 ? ' pa-meta-remaining-low' : ''}`}>
                {formatRemaining(remainingMs)}
              </span>
            </span>
          </div>
          <div className="pa-qc-body">
            <div className="pa-qc-fields">
              <div className="pa-qc-field"><span className="pa-qc-field-k">Batch No.</span><span className="pa-qc-field-v">{cellVal(row.batch_no)}</span></div>
              <div className="pa-qc-field"><span className="pa-qc-field-k">Dryer</span><span className="pa-qc-field-v">{cellVal(row.dryer)}</span></div>
              <div className="pa-qc-field"><span className="pa-qc-field-k">Product</span><span className="pa-qc-field-v">{cellVal(row.product)}</span></div>
              <div className="pa-qc-field"><span className="pa-qc-field-k">Moisture (%)</span><span className="pa-qc-field-v">{cellVal(row.moisture_pct)}</span></div>
              <div className="pa-qc-field"><span className="pa-qc-field-k">Suspensibility (%)</span><span className="pa-qc-field-v">{cellVal(row.suspensibility_pct)}</span></div>
              <div className="pa-qc-field"><span className="pa-qc-field-k">Susp. Sample Time</span><span className="pa-qc-field-v">{cellVal(row.susp_sample_time)}</span></div>
              <div className="pa-qc-field"><span className="pa-qc-field-k">Susp. Bag No.</span><span className="pa-qc-field-v">{cellVal(row.susp_bag_no)}</span></div>
            </div>
            {(wet.length > 0 || dry.length > 0 || moist.length > 0) && (
              <div className="pa-qc-sieves">
                <SieveLogTable title="Dry Sieve — recorded" log={dry} />
                <SieveLogTable title="Wet Sieve — recorded" log={wet} />
                <MoistureLogTable title="Moisture — recorded" log={moist} grade={row.grade} />
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}

// ── New full-form card for qc_live_activity rows (has complete form data) ─────
const QC_UNSAVED_MS = 12 * 60 * 60 * 1000
const QC_TAB_LABEL = { rm: 'Raw Material', ip: 'In-Process', fg: 'Finished Goods' }

function qcLiveExpiresAt(r) {
  return r.saved
    ? new Date(r.saved_at || r.last_activity_at).getTime() + EXPIRY_MS
    : new Date(r.last_activity_at).getTime() + QC_UNSAVED_MS
}
function isQcLiveActive(r) { return qcLiveExpiresAt(r) > Date.now() }

function QcLiveCard({ row }) {
  const [open, setOpen] = useState(false)
  const v = row.values || {}
  const remainingMs = qcLiveExpiresAt(row) - Date.now()
  const updated = row.last_activity_at ? new Date(row.last_activity_at) : null
  const savedAt = row.saved_at ? new Date(row.saved_at) : null
  const header = [
    'Quality Control — ' + (QC_TAB_LABEL[row.tab] || row.tab),
    v.batch_no ? 'Batch ' + v.batch_no : null,
    v.date ? formatDate(v.date) : null,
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
            {row.saved ? '✅ Saved — shows for 36 hours' : '✏️ Being entered — live, not saved yet'}
          </span>
          <span style={{ fontSize: '0.85rem', color: '#555' }}>{open ? '▼' : '▶'}</span>
        </span>
      </div>

      {open && (
        <>
          <div className="pa-group-meta">
            <span className="pa-meta-item">
              <span className="pa-meta-k">Status</span>
              <span className="pa-meta-v">{row.saved ? 'Saved' : 'Live (not saved)'}</span>
            </span>
            <span className="pa-meta-item">
              <span className="pa-meta-k">{row.saved ? 'Saved at' : 'Last update'}</span>
              <span className="pa-meta-v">{row.saved ? (savedAt ? stamp12hr(savedAt) : '—') : (updated ? stamp12hr(updated) : '—')}</span>
            </span>
            <span className="pa-meta-item">
              <span className="pa-meta-k">Remaining</span>
              <span className={`pa-meta-v pa-meta-remaining${remainingMs < 60 * 60 * 1000 ? ' pa-meta-remaining-low' : ''}`}>
                {formatRemaining(remainingMs)}
              </span>
            </span>
          </div>

          <QcRecordView record={{ id: row.id, tab: row.tab, tested_by: row.tested_by, values: v, created_at: row.saved_at || row.created_at }} />
        </>
      )}
    </div>
  )
}
// Per-dryer-group card with its own collapse toggle.
function DryerGroupCard({ g }) {
  const [open, setOpen] = useState(false)
  const submittedAt = g.lastSavedAt ? new Date(g.lastSavedAt) : null
  const remainingMs = submittedAt ? EXPIRY_MS - (Date.now() - submittedAt.getTime()) : 0
  return (
    <div className={`pa-group pa-group-${g.dryerType}`}>
      <div className="pa-group-header" style={{ cursor: 'pointer' }} onClick={() => setOpen(o => !o)}>
        <span className="pa-group-title">
          <span className="pa-group-icon" aria-hidden="true"></span>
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
            <span className="pa-meta-item">
              <span className="pa-meta-k">Batch No.</span>
              <span className="pa-meta-v">{cellVal(g.batchNo)}</span>
            </span>
            <span className="pa-meta-item">
              <span className="pa-meta-k">Shift</span>
              <span className="pa-meta-v">{cellVal(g.shift)}</span>
            </span>
            <span className="pa-meta-item">
              <span className="pa-meta-k">Submitted</span>
              <span className="pa-meta-v">{submittedAt ? stamp12hr(submittedAt) : '—'}</span>
            </span>
            <span className="pa-meta-item">
              <span className="pa-meta-k">Remaining</span>
              <span className={`pa-meta-v pa-meta-remaining${remainingMs < 60 * 60 * 1000 ? ' pa-meta-remaining-low' : ''}`}>
                {formatRemaining(remainingMs)}
              </span>
            </span>
          </div>

          <ActivityTable group={g} />
        </>
      )}
    </div>
  )
}

// Clickable heading of a record block (click to show / hide its 36-hour data).
function BlockTitle({ open, onClick, count, children }) {  return (
    <h2 className="pa-block-title">
      <button type="button" className="pa-block-toggle" onClick={onClick} aria-expanded={open}>
        <span className="pa-block-caret" aria-hidden="true">{open ? '▼' : '▶'}</span>
        <span className="pa-block-name">{children}</span>
        {typeof count === 'number' && <span className="pa-block-count">{count}</span>}
        <span className="pa-block-hint">{open ? 'Click to hide' : 'Click to view last 36 hours'}</span>
      </button>
    </h2>
  )
}

export default function ProductionActivity() {
  const [rows, setRows] = useState([])
  const [qcRows, setQcRows] = useState([])   // qc_live_activity (live Quality Control feed: RM / IP / FG)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [lastUpdated, setLastUpdated] = useState(null)
  // tick re-renders periodically so entries that cross the 36h line
  // drop out of the view even without a new Realtime event.
  const [, setTick] = useState(0)
  const channelRef = useRef(null)
  // Each record block is collapsed until clicked; only then is its data shown.
  const [open, setOpen] = useState({ dryer: false, qc: false, bo: false })
  const toggle = key => setOpen(o => ({ ...o, [key]: !o[key] }))

  const fetchRows = useCallback(async () => {
    if (!supabaseReady || !supabase) {
      setError('Supabase not configured.')
      setLoading(false)
      return
    }
    const cutoff = new Date(Date.now() - EXPIRY_MS).toISOString()

    const cutoff12 = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString()

    const [dryerRes, qcLiveRes, qcDraftRes, qcRecordsRes] = await Promise.all([
      supabase
        .from('dryer_hourly_draft')
        .select('dryer_type, log_date, hour, shift, values, operator, last_saved_at')
        .gt('last_saved_at', cutoff)
        .order('log_date', { ascending: false }),
      supabase
        .from('qc_live_activity')
        .select('id, tab, tested_by, values, saved, saved_at, last_activity_at, created_at')
        .gt('last_activity_at', cutoff)
        .order('last_activity_at', { ascending: false }),
      // Old feed — summary only, used to show cards for entries before new code
      supabase
        .from('qc_activity_draft')
        .select('dryer, log_date, grade, product, batch_no, moisture_pct, moisture_log, suspensibility_pct, susp_sample_time, susp_bag_no, wet_sieve_log, dry_sieve_log, tested_by, went_live_at, last_saved_at')
        .gt('last_saved_at', cutoff12)
        .order('log_date', { ascending: false }),
      // Saved records from the last 36 hours — has full form data including
      // formula inputs. Used to fill in blank values on draft-sourced cards.
      supabase
        .from('quality_control_records')
        .select('id, created_at, tab, tested_by, values')
        .eq('tab', 'fg')
        .gt('created_at', cutoff)
        .order('created_at', { ascending: false }),
    ])

    if (dryerRes.error) {
      setError(dryerRes.error.message)
    } else {
      setError('')
      setRows(dryerRes.data || [])
      setLastUpdated(new Date())
    }
    // Merge qc_live_activity + qc_activity_draft into one list.
    // qc_activity_draft rows are converted to the qc_live_activity shape so
    // QcLiveCard can render them. They are always FG and always "saved".
    // A draft row is skipped if qc_live_activity already has a row for the
    // same batch (avoid duplicates after migration 071 runs).
    if (qcLiveRes.error) {
      console.warn('[QC Activity] qc_live_activity fetch failed:', qcLiveRes.error.message, qcLiveRes.error)
    }
    const liveRows = (qcLiveRes.data || []).map(r => ({ ...r, source: 'live' }))
    const normalize = s => String(s || '').trim().toLowerCase()
    const normalizeGrade = g => { const s = normalize(g); return (!s || s === 'normal') ? 'normal' : s }
    const liveKeys = new Set(liveRows.map(r => {
      const v = r.values || {}
      return `${normalize(v.dryer)}|${normalize(v.date)}|${normalizeGrade(v.grade)}|${normalize(v.batch_no)}`
    }))

    // Build a lookup of saved records keyed by (dryer|date|grade|batch_no)
    const savedByKey = {}
    ;(qcRecordsRes.data || []).forEach(r => {
      const v = r.values || {}
      const key = `${normalize(v.dryer)}|${normalize(v.date)}|${normalizeGrade(v.grade)}|${normalize(v.batch_no)}`
      if (!savedByKey[key]) savedByKey[key] = v
    })

    const draftRows = (qcDraftRes.data || []).filter(a => {
      const key = `${normalize(a.dryer)}|${normalize(a.log_date)}|${normalizeGrade(a.grade)}|${normalize(a.batch_no)}`
      return !liveKeys.has(key)
    }).map(a => {
      const draftKey = `${normalize(a.dryer)}|${normalize(a.log_date)}|${normalizeGrade(a.grade)}|${normalize(a.batch_no)}`
      // Use the full saved record values if available, otherwise fall back to
      // the summary fields from qc_activity_draft.
      const savedVals = savedByKey[draftKey]
      const values = savedVals ? savedVals : {
        date:                a.log_date,
        batch_no:            a.batch_no,
        product:             a.product || 'sulphur80wdg',
        grade:               (a.grade === 'normal' || !a.grade) ? null : a.grade,
        dryer:               a.dryer,
        tested_by:           a.tested_by,
        fg_moisture:         a.moisture_pct != null ? String(a.moisture_pct) : '',
        fg_moisture_log:     Array.isArray(a.moisture_log)  ? a.moisture_log  : [],
        fg_wetSieve_log:     Array.isArray(a.wet_sieve_log) ? a.wet_sieve_log : [],
        fg_drySieve_log:     Array.isArray(a.dry_sieve_log) ? a.dry_sieve_log : [],
        fg_susp:             a.suspensibility_pct != null ? String(a.suspensibility_pct) : '',
        fg_susp_sample_time: a.susp_sample_time || null,
        fg_susp_bag_no:      a.susp_bag_no || null,
      }
      return {
        id:               `draft|${a.dryer}|${a.log_date}|${a.grade}|${a.batch_no}`,
        tab:              'fg',
        tested_by:        a.tested_by,
        values,
        saved:            !!savedVals,
        saved_at:         savedVals ? a.last_saved_at : null,
        last_activity_at: a.last_saved_at,
        created_at:       a.went_live_at || a.last_saved_at,
        source:           'draft',
      }
    })
    setQcRows([...liveRows, ...draftRows])
    setLastUpdated(new Date())
    setLoading(false)
  }, [])

  // Initial fetch, then subscribe to Realtime on BOTH tables; clean up on unmount.
  useEffect(() => {
    fetchRows()

    if (!supabaseReady || !supabase) return

    const channel = supabase
      .channel('production_activity')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'dryer_hourly_draft' },
        () => { fetchRows() }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'qc_live_activity' },
        () => { fetchRows() }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'qc_activity_draft' },
        () => { fetchRows() }
      )
      .subscribe()
    channelRef.current = channel

    // Fallback refresh + expiry re-evaluation every 60s even if Realtime
    // is disabled for the project.
    const timer = setInterval(() => {
      setTick(t => t + 1)
      fetchRows()
    }, 60 * 1000)

    return () => {
      clearInterval(timer)
      if (channelRef.current) supabase.removeChannel(channelRef.current)
      channelRef.current = null
    }
  }, [fetchRows])

  const groups = groupRows(rows)
  const qcGroups = qcRows.filter(isQcLiveActive)
    .sort((x, y) => (x.saved === y.saved ? new Date(y.last_activity_at) - new Date(x.last_activity_at) : (x.saved ? 1 : -1)))

  return (
    <div className="pa-wrapper">

      {/* ── Header bar ── */}
      <div className="pa-header">
        <div className="pa-header-left">
          <span className="pa-header-icon" aria-hidden="true">📊</span>
          <div>
            <div className="pa-title">Activity</div>
            <div className="pa-subtitle">
              Live records from Dryer Operator, Quality Control and Batch Operator — View only <span className="pa-subtitle-hi">| केवल पढ़ने के लिए</span>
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
      {error && <div className="pa-error">Error: {error}</div>}

      {/* ── Block 1: Dryer Operator Record ── */}
      <section className="pa-block pa-block-dryer">
      <BlockTitle open={open.dryer} onClick={() => toggle('dryer')}>Dryer Operator Record</BlockTitle>
      {open.dryer && !loading && !error && groups.length === 0 && (
        <div className="pa-status">No active Dryer Operator entries in the last 36 hours.</div>
      )}

      {open.dryer && groups.map(g => (
        <DryerGroupCard key={`${g.dryerType}|${g.date}`} g={g} />
      ))}

      </section>

      {/* ── Block 2: Quality Control Record ── */}
      <section className="pa-block pa-block-qc">
        <BlockTitle open={open.qc} onClick={() => toggle('qc')}>Quality Control Record</BlockTitle>
        {open.qc && !loading && !error && qcGroups.length === 0 && (
          <div className="pa-status">No active Quality Control entries (live entries show while being entered; saved ones for 36 hours).</div>
        )}
        {open.qc && qcGroups.map(r => (
          <QcLiveCard key={r.source === 'draft' ? `draft|${r.dryer}|${r.log_date}|${r.grade}|${r.batch_no}` : r.id} row={r} />
        ))}
      </section>

      {/* ── Block 3: Batch Operator Record (own live feed) ── */}
      <section className="pa-block pa-block-bo">
        <BlockTitle open={open.bo} onClick={() => toggle('bo')}>Batch Operator Record</BlockTitle>
        {open.bo && <BatchOperatorActivity />}
      </section>
    </div>
  )
}
