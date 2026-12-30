import React, { useState, useEffect, useRef, useCallback } from 'react'
import { supabase, supabaseReady } from '../supabaseClient'
import { formatDate } from '../utils/formatDate.js'
import { QcRecordView } from './QualityCheck/MyRecords.jsx'
import './QualityCheck/MyRecords.css'
import { computeDryerTotals } from '../utils/dryerTotals.js'
import DryerFieldHistory, { hasFieldHistory } from './DryerFieldHistory.jsx'
import BatchOperatorActivity from './BatchOperatorActivity.jsx'
import SlurryOperatorActivity from './SlurryOperatorActivity.jsx'
import { Bags25TotalCell, Bags5010TotalCell, KgTotalCell, TotalsLeadCell } from './DryerTotalCell.jsx'
import { mergeHistoryByTs } from './dryerHistory.js'
import './DryerRecords.css'
import './DryerSection.css'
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

// ─── Hook to merge history from dryer_hourly_draft ────────────────────────────
function useDryerGroupWithHistory(group) {
  const [merged, setMerged] = useState(group)
  useEffect(() => {
    setMerged(group)
    if (!group || !group.log_rows || !supabaseReady || !supabase || !group.dryer_type || !group.log_date) return
    let cancelled = false
    ;(async () => {
      try {
        const { data, error } = await supabase
          .from('dryer_hourly_draft')
          .select('hour, values, last_saved_at')
          .eq('dryer_type', group.dryer_type)
          .eq('log_date', group.log_date)
        if (cancelled || error || !Array.isArray(data) || data.length === 0) {
          return
        }
        // latest save per hour
        const byHour = {}
        data.forEach(d => {
          const prev = byHour[d.hour]
          const t = d.last_saved_at ? new Date(d.last_saved_at).getTime() : 0
          const pt = prev && prev.last_saved_at ? new Date(prev.last_saved_at).getTime() : -1
          if (!prev || t >= pt) byHour[d.hour] = d
        })
        
        let changed = false
        const nextLogRows = (group.log_rows || []).map((r, i) => {
          if (!r || typeof r !== 'object') return r
          const slot = TIME_SLOTS[i]
          const d = byHour[slot]
          if (!d || !d.values || typeof d.values !== 'object') return r
          
          const hasDraftHist = d.values.__hist && typeof d.values.__hist === 'object'
            && Object.keys(d.values.__hist).length > 0
          if (hasDraftHist) {
            changed = true
            return mergeHistoryByTs(d.values, r)
          }
          return r
        })
        
        if (changed && !cancelled) {
          setMerged({ ...group, log_rows: nextLogRows })
        }
      } catch (e) {
        // history merge is display-only — never block the view
        console.error('History merge error:', e)
      }
    })()
    return () => { cancelled = true }
  }, [group])
  return merged
}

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

const MAINTENANCE_OPTIONS = [
  { key: 'shifter_screen', label: 'Shifter-Screen Cleaning' },
  { key: 'atomizer_water', label: 'Running the Atomizer on Water' },
]

// Out-of-limit underline styling
const CAUTION_STYLE = {
  textDecoration: 'underline',
  textDecorationColor: '#000',
  textDecorationThickness: '2px',
  textUnderlineOffset: '2px',
  fontWeight: 700,
  cursor: 'help',
}

function ReadonlyCell({ value, isTemp, row, field }) {
  const display = (value ?? '').toString().trim()
  const hasHist = !!field && hasFieldHistory(row, field)
  const caution = field && row && row.__cautions && typeof row.__cautions === 'object'
    ? row.__cautions[field] : undefined
  return (
    <td className={isTemp ? 'drec-temp-cell' : ''} style={hasHist ? { verticalAlign: 'middle' } : undefined}>
      <div className="drec-cell-val">
        {display
          ? (caution
              ? <span style={CAUTION_STYLE} title={caution === 'high' ? '⚠ Value is greater than the limit' : '⚠ Value is smaller than the limit'}>{display}</span>
              : display)
          : <span className="drec-blank">—</span>}
      </div>
      {hasHist && <DryerFieldHistory row={row} field={field} />}
    </td>
  )
}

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
  
  // Build log_rows array in the same format as DryerRecords uses
  const log_rows = TIME_SLOTS.map((slot, i) => {
    const v = group.hours[slot]
    if (!v) return {}
    
    // Generate timestamp from __ts data if timestamp field is empty
    let displayTimestamp = v.timestamp || ''
    if (!displayTimestamp && v.__ts && typeof v.__ts === 'object') {
      const isoTimestamps = Object.values(v.__ts).filter(ts => typeof ts === 'string' && ts)
      if (isoTimestamps.length > 0) {
        try {
          const tsDate = new Date(isoTimestamps[0])
          if (!Number.isNaN(tsDate.getTime())) {
            displayTimestamp = tsDate.toLocaleTimeString('en-IN', {
              hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true,
              timeZone: 'Asia/Kolkata',
            })
          }
        } catch (e) {
          // Fallback
        }
      }
    }
    
    return {
      ...v,
      timestamp: displayTimestamp,
    }
  })
  
  const totals = computeDryerTotals(log_rows)
  
  return (
    <div style={{ width: '100%', overflowX: 'auto', display: 'block' }}>
      <div className="dr-table-section" style={{ display: 'block', width: '100%' }}>
        <div className="dr-table-scroll" style={{ width: '100%' }}>
          <table className="dr-table">
            <colgroup>
              <col className="dr-col-time" />
              <col className="dr-col-temp" /><col className="dr-col-temp" /><col className="dr-col-temp" />
              <col className="dr-col-temp" /><col className="dr-col-temp" /><col className="dr-col-temp" />
              <col className="dr-col-normal" /><col className="dr-col-normal" />
              <col className="dr-col-normal" /><col className="dr-col-normal" /><col className="dr-col-normal" />
              <col className="dr-col-text" />
              <col className="dr-col-normal" /><col className="dr-col-normal" /><col className="dr-col-normal" />
              <col className="dr-col-text" /><col className="dr-col-text" /><col className="dr-col-remarks" />
              <col className="dr-col-text" />
              <col className="dr-col-maint" />
              <col className="dr-col-timestamp" />
            </colgroup>

            <thead>
              <tr className="dr-thead-r1">
                <th className="dr-th-time" rowSpan={2}>
                  Time<br /><span className="dr-hi">समय</span>
                </th>
                <th className="dr-temperature-group" colSpan={3}>
                  Temperature Deg. Cent.<br /><span className="dr-hi">तापमान (°C)</span>
                </th>
                <th className="dr-temperature-group" colSpan={3}>
                  Temperature Deg. Cent.<br /><span className="dr-hi">तापमान (°C)</span>
                </th>
                <th rowSpan={2}>Atomizer Freq.<br /><span className="dr-hi">एटमाइज़र फ्रीक्वेंसी</span></th>
                <th rowSpan={2}>Feed F.C.<br /><span className="dr-hi">फीड एफ.सी.</span></th>
                <th rowSpan={2}>C.Pressure<br /><span className="dr-hi">सी. दबाव</span></th>
                <th rowSpan={2}>Feed Pressure<br /><span className="dr-hi">फीड दबाव</span></th>
                <th rowSpan={2}>Pt. Temp<br /><span className="dr-hi">पीटी. तापमान</span></th>
                <th rowSpan={2}>Batch No.<br /><span className="dr-hi">बैच नं.</span></th>
                <th rowSpan={2}>No. of Bag Per Hours(25)<br /><span className="dr-hi">बैग प्रति घंटा (25)</span></th>
                <th rowSpan={2}>Bag Size By Wt.(25)<br /><span className="dr-hi">बैग का वजन (25)</span></th>
                <th rowSpan={2}>No. of Bag Per Hours(50/1000)<br /><span className="dr-hi">बैग प्रति घंटा (50/1000)</span></th>
                <th rowSpan={2}>Bag Size By Wt(50/1000)<br /><span className="dr-hi">बैग का वजन (50/1000)</span></th>
                <th rowSpan={2}>Kg./Hour Production<br /><span className="dr-hi">किग्रा/घंटा</span></th>
                <th rowSpan={2}>Colour/Normal/OMRI<br /><span className="dr-hi">रंग/सामान्य</span></th>
                <th rowSpan={2}>I.D. Frequency<br /><span className="dr-hi">आईडी फ्रीक्वेंसी</span></th>
                <th rowSpan={2}>Remarks<br /><span className="dr-hi">टिप्पणी</span></th>
                <th rowSpan={2}>Operator Name<br /><span className="dr-hi">ऑपरेटर का नाम</span></th>
                <th rowSpan={2}>Maintenance<br /><span className="dr-hi">रखरखाव</span></th>
                <th rowSpan={2}>Timestamp<br /><span className="dr-hi">समय टिकट</span></th>
              </tr>
              <tr className="dr-thead-r2">
                <th className="dr-temp-subheader">Inlet<br /><span className="dr-hi">इनलेट</span></th>
                <th className="dr-temp-subheader">Outlet<br /><span className="dr-hi">आउटलेट</span></th>
                <th className="dr-temp-subheader">Actual<br /><span className="dr-hi">वास्तविक</span></th>
                <th className="dr-temp-subheader">IFBD</th>
                <th className="dr-temp-subheader">FBD</th>
                <th className="dr-temp-subheader">Chamber<br /><span className="dr-hi">चैम्बर</span></th>
              </tr>
            </thead>

            <tbody>
              {TIME_SLOTS.map((slot, i) => {
                const row = log_rows[i] || {}
                const hasSaved = !!row.saved || !!row.timestamp
                
                const trail = (() => {
                  if (Array.isArray(row.__events) && row.__events.length > 0) {
                    return row.__events.map((e, idx) => {
                      const label = idx === 0 ? 'Original' : 'Edited'
                      const ts = e && e.ts ? new Date(e.ts).toLocaleTimeString('en-IN', {
                        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true,
                        timeZone: 'Asia/Kolkata',
                      }) : ''
                      return ts ? `${label}: ${ts}` : label
                    }).join('\n')
                  }
                  return row.timestamp || ''
                })()

                return (
                  <tr key={slot}
                    className={`${i % 2 !== 0 ? 'dr-tr-alt' : ''} ${hasSaved ? 'dr-row-saved' : ''}`}>

                    <td className="dr-td-time">{slot}</td>

                    {/* Temperature cols */}
                    <ReadonlyCell row={row} field="temp_inlet" value={row.temp_inlet}    isTemp />
                    <ReadonlyCell row={row} field="temp_outlet" value={row.temp_outlet}   isTemp />
                    <ReadonlyCell row={row} field="temp_actual" value={row.temp_actual}   isTemp />
                    <ReadonlyCell row={row} field="temp_fbd1" value={row.temp_fbd1}     isTemp />
                    <ReadonlyCell row={row} field="temp_fbd2" value={row.temp_fbd2}     isTemp />
                    <ReadonlyCell row={row} field="temp_chamber" value={row.temp_chamber}  isTemp />

                    {/* Other numeric */}
                    <ReadonlyCell row={row} field="atomizer_freq" value={row.atomizer_freq} />
                    <ReadonlyCell row={row} field="feed_fc" value={row.feed_fc} />
                    <ReadonlyCell row={row} field="c_pressure" value={row.c_pressure} />
                    <ReadonlyCell row={row} field="pressure" value={row.pressure} />
                    <ReadonlyCell row={row} field="pt_temp" value={row.pt_temp} />

                    {/* Text */}
                    <ReadonlyCell row={row} field="batch_no" value={row.batch_no} />
                    <ReadonlyCell row={row} field="bags_per_hr" value={row.bags_per_hr} />
                    <ReadonlyCell row={row} field="bag_size_wt" value={row.bag_size_wt} />
                    <ReadonlyCell row={row} field="bags_per_hr_50" value={row.bags_per_hr_50} />
                    <ReadonlyCell row={row} field="bag_size_wt_50" value={row.bag_size_wt_50} />
                    <ReadonlyCell row={row} field="kg_per_hr" value={row.kg_per_hr} />
                    <ReadonlyCell row={row} field="colour" value={row.colour} />
                    <ReadonlyCell row={row} field="id_frequency" value={row.id_frequency} />
                    <ReadonlyCell row={row} field="remarks" value={row.remarks} />

                    {/* Operator name */}
                    <td className="dr-td-operator">
                      {row.operator_name
                        ? <span className="dr-operator-badge">{row.operator_name}</span>
                        : <span className="dr-ts-empty">—</span>}
                    </td>

                    {/* Maintenance */}
                    <td className="dr-td-maint">
                      {MAINTENANCE_OPTIONS.map(opt => {
                        const iso = (row.maintenance || {})[opt.key] || ''
                        if (!iso) return null
                        const d = new Date(iso)
                        const label = isNaN(d.getTime()) ? '' : d.toLocaleTimeString('en-IN', {
                          hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true,
                          timeZone: 'Asia/Kolkata',
                        })
                        return (
                          <div key={opt.key} className="dr-maint-opt">
                            <span className="drec-maint-check">✓</span>
                            <span className="dr-maint-label">{opt.label}</span>
                            {label && <span className="dr-maint-time">{label}</span>}
                          </div>
                        )
                      })}
                      {!MAINTENANCE_OPTIONS.some(opt => !!(row.maintenance || {})[opt.key]) && (
                        <span className="dr-ts-empty">—</span>
                      )}
                      <DryerFieldHistory row={row} field="maintenance" />
                    </td>

                    {/* Timestamp */}
                    <td className="dr-td-ts">
                      {trail && typeof trail === 'string' && trail.trim()
                        ? <span className="dr-ts-badge" style={{ whiteSpace: 'pre-line' }}>{trail}</span>
                        : row.timestamp && typeof row.timestamp === 'string' && row.timestamp.trim()
                        ? <span className="dr-ts-badge" style={{ whiteSpace: 'pre-line' }}>{row.timestamp}</span>
                        : <span className="dr-ts-empty">—</span>}
                    </td>
                  </tr>
                )
              })}
            </tbody>

            {/* Totals row */}
            <tfoot>
              <tr className="dr-kg-total-row">
                <TotalsLeadCell colSpan={13} />
                <Bags25TotalCell totals={totals} />
                <Bags5010TotalCell totals={totals} />
                <KgTotalCell value={totals.kg} />
                <td colSpan={6} />
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    </div>
  )
}

function DryerGroupCard({ g }) {
  const [open, setOpen] = useState(false)
  const mergedGroup = useDryerGroupWithHistory(g)
  const submittedAt = g.last_saved_at ? new Date(g.last_saved_at) : null
  const remainingMs = submittedAt ? EXPIRY_MS - (Date.now() - submittedAt.getTime()) : 0
  
  const isInProgress = g.status === 'in_progress'
  const statusColor = isInProgress ? '#ff9800' : '#4caf50'
  const statusLabel = isInProgress ? '🔄 In Progress' : '✅ Saved'
  
  return (
    <div className={`pa-group pa-group-${g.dryer_type}`}>
      <div className="pa-group-header" style={{ cursor: 'pointer' }} onClick={() => setOpen(o => !o)}>
        <span className="pa-group-title">
          <span className="pa-group-icon" aria-hidden="true">🌡️</span>
          {groupHeader(g)}
        </span>
        <span style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <span style={{ fontSize: '12px', fontWeight: 600, color: statusColor }}>
            {statusLabel}
          </span>
          <span className="pa-24h-pill">🕐 Showing lasts upto 36 hours only</span>
          <span style={{ fontSize: '0.85rem', color: '#fff' }}>{open ? '▼' : '▶'}</span>
        </span>
      </div>
      {open && (
        <>
          <div className="pa-group-meta">
            <span className="pa-meta-item"><span className="pa-meta-k">Batch No.</span><span className="pa-meta-v">{cellVal(g.batchNo)}</span></span>
            <span className="pa-meta-item"><span className="pa-meta-k">Shift</span><span className="pa-meta-v">{cellVal(g.shift)}</span></span>
            <span className="pa-meta-item"><span className="pa-meta-k">{isInProgress ? 'Last Update' : 'Submitted'}</span><span className="pa-meta-v">{submittedAt ? stamp12hr(submittedAt) : '—'}</span></span>
            {!isInProgress && (
              <span className="pa-meta-item">
                <span className="pa-meta-k">Remaining</span>
                <span className={`pa-meta-v pa-meta-remaining${remainingMs < 60 * 60 * 1000 ? ' pa-meta-remaining-low' : ''}`}>{formatRemaining(remainingMs)}</span>
              </span>
            )}
          </div>
          <ActivityTable group={mergedGroup} />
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

// ─── Main component ───────────────────────────────────────────────────────────
export default function ProductionActivity() {
  const [rows,    setRows]    = useState([])
  const [loading, setLoading] = useState(true)
  const [error,   setError]   = useState('')
  const [lastUpdated, setLastUpdated] = useState(null)
  const [, setTick] = useState(0)
  const channelRef = useRef(null)
  const [open, setOpen] = useState({ dryer: false, qc: false, bo: false, so: false })
  const toggle = key => setOpen(o => ({ ...o, [key]: !o[key] }))
  const [qcRows, setQcRows] = useState([])
  const [openRowId, setOpenRowId] = useState(null)
  const qcLiveRowRef = useRef(null)  // realtime channel for the expanded row
  const [dryerTableRows, setDryerTableRows] = useState([])  // Saved dryer records for table view
  const [modalDryerId, setModalDryerId] = useState(null)  // Which dryer record to show in modal (not inline)
  const [modalQcId, setModalQcId] = useState(null)        // Which QC record to show in modal (not inline)
  const dryerLiveRowRef = useRef(null)  // realtime channel for expanded dryer row

  // When a row is expanded, subscribe to live changes for that specific row
  // so the accordion updates in real time as the operator types.
  // When closed or switched, unsubscribe the previous channel.
  useEffect(() => {
    if (qcLiveRowRef.current) {
      supabase.removeChannel(qcLiveRowRef.current)
      qcLiveRowRef.current = null
    }
    if (!openRowId || !supabaseReady || !supabase) return
    const ch = supabase
      .channel(`qc_live_row_${openRowId}`)
      .on('postgres_changes', {
        event: '*', schema: 'public', table: 'qc_live_draft',
        filter: `id=eq.${openRowId}`,
      }, payload => {
        if (payload.eventType === 'DELETE') return
        const updated = payload.new
        if (!updated) return
        setQcRows(prev => prev.map(r => r.id === openRowId ? { ...r, ...updated } : r))
      })
      .subscribe()
    qcLiveRowRef.current = ch
    return () => {
      if (qcLiveRowRef.current) {
        supabase.removeChannel(qcLiveRowRef.current)
        qcLiveRowRef.current = null
      }
    }
  }, [openRowId])

  const fetchRows = useCallback(async () => {
    if (!supabaseReady || !supabase) {
      setError('Supabase not configured.')
      setLoading(false)
      return
    }
    const cutoff    = new Date(Date.now() - EXPIRY_MS).toISOString()

    // ── Dryer Table fetch (Saved records + recent live records) ────────────────────
    try {
      const now = Date.now()
      const dryerMap = new Map()
      
      // Fetch saved records from dryer_logs (limit to 500 recent records)
      const dryerSavedRes = await supabase
        .from('dryer_logs')
        .select('id, dryer_type, date, operator, log_rows, created_at')
        .order('created_at', { ascending: false })
        .limit(500)

      if (dryerSavedRes.data && Array.isArray(dryerSavedRes.data)) {
        dryerSavedRes.data.forEach(r => {
          if (!r || !r.dryer_type || !r.date) return
          const refTime = r.created_at ? new Date(r.created_at).getTime() : null
          // Keep all records (don't filter by 36h strictly - let display handle it)
          const key = `${r.dryer_type}|${r.date}`
          if (!dryerMap.has(key)) {
            dryerMap.set(key, {
              id: r.id || `dryer_${r.dryer_type}_${r.date}`,
              dryer_type: r.dryer_type,
              log_date: r.date,
              operator_name: r.operator || '',
              last_saved_at: r.created_at,
              log_rows: Array.isArray(r.log_rows) ? r.log_rows : [],
              saved: true,
            })
          }
        })
      }
      
      // Also fetch recent live entries from dryer_hourly_draft and GROUP them by dryer+date
      const dryerLiveRes = await supabase
        .from('dryer_hourly_draft')
        .select('dryer_type, log_date, hour, shift, values, operator, last_saved_at')
        .order('log_date', { ascending: false })
        .order('hour', { ascending: true })
        .limit(500)

      if (dryerLiveRes.data && Array.isArray(dryerLiveRes.data)) {
        // Group live entries by dryer+date
        const liveByDryer = new Map()
        dryerLiveRes.data.forEach(r => {
          if (!r || !r.dryer_type || !r.log_date) return
          if (!r.last_saved_at) return
          
          const key = `${r.dryer_type}|${r.log_date}`
          
          if (!liveByDryer.has(key)) {
            liveByDryer.set(key, {
              dryer_type: r.dryer_type,
              log_date: r.log_date,
              operator: r.operator,
              last_saved_at: r.last_saved_at,
              log_rows: [],
            })
          }
          
          const entry = liveByDryer.get(key)
          // Add this hour's data to log_rows, preserving FULL values object
          // (which includes __hist, __ts, __events for edit history display)
          if (r.values) {
            entry.log_rows.push({
              hour: r.hour,
              shift: r.shift,
              ...r.values,  // spreads flat fields + __hist + __ts + __events
              last_saved_at: r.last_saved_at,  // per-hour save time
              timestamp: r.values.timestamp || ''  // display timestamp from values
            })
          }
          
          // Update last_saved_at to most recent
          if (new Date(r.last_saved_at) > new Date(entry.last_saved_at)) {
            entry.last_saved_at = r.last_saved_at
          }
        })
        
        // Add live entries only if no saved record exists for that dryer+date
        liveByDryer.forEach((r, key) => {
          if (!dryerMap.has(key)) {
            dryerMap.set(key, {
              id: `draft_${r.dryer_type}_${r.log_date}`,
              dryer_type: r.dryer_type,
              log_date: r.log_date,
              operator_name: r.operator || '',
              last_saved_at: r.last_saved_at,
              log_rows: r.log_rows,
              saved: false,
              status: 'in_progress',
              __sortKey: 0,  // In progress first
            })
          }
        })
      }
      
      // Update saved records to add status and sort key
      dryerSavedRes.data?.forEach(r => {
        const key = `${r.dryer_type}|${r.date}`
        const existing = dryerMap.get(key)
        if (existing) {
          existing.status = 'saved'
          existing.__sortKey = 1  // Saved after in progress
        }
      })
      
      // Sort: in-progress first, then by most recent
      const sortedDryer = Array.from(dryerMap.values()).sort((a, b) => {
        if (a.__sortKey !== b.__sortKey) return a.__sortKey - b.__sortKey
        const ta = a.last_saved_at ? new Date(a.last_saved_at).getTime() : 0
        const tb = b.last_saved_at ? new Date(b.last_saved_at).getTime() : 0
        return tb - ta  // most recent first
      })
      
      setDryerTableRows(sortedDryer)
    } catch (err) {
      console.error('Dryer fetch error:', err)
      setDryerTableRows([])
    }

    // ── QC Activity fetch ──────────────────────────────────────────────────
    // Fetch last 36h of QC data from TWO sources:
    // 1. qc_live_draft — unsaved drafts (what operators are currently filling)
    // 2. quality_control_records — saved records (what was completed)
    // Then merge and deduplicate by (tab, batch_no, date, dryer).
    try {
      const cutoffQc  = new Date(Date.now() - EXPIRY_MS).toISOString()
      const qcDateCutoff = (() => {
        const d = new Date(); d.setDate(d.getDate() - 2)
        return d.toISOString().slice(0, 10)
      })()
      console.log('[PA] Starting QC fetch with cutoffQc:', cutoffQc, 'qcDateCutoff:', qcDateCutoff)

      // Fetch unsaved live drafts
      const qcLiveRes = await supabase
        .from('qc_live_draft')
        .select('id, uid, tab, batch_no, date, grade, material, product, values, saved_at, updated_at')
        .or(`date.gte.${qcDateCutoff},updated_at.gte.${cutoffQc}`)
        .order('updated_at', { ascending: false })
        .limit(500)
      
      // Fetch recently saved records (last 36h)
      const qcSavedRes = await supabase
        .from('quality_control_records')
        .select('id, created_at, tab, date, tested_by, values')
        .gte('created_at', cutoffQc)
        .order('created_at', { ascending: false })
        .limit(500)

      console.log('[PA] QC fetch - live:', qcLiveRes.data?.length || 0, 'saved:', qcSavedRes.data?.length || 0)
      
      if (!qcLiveRes.error && !qcSavedRes.error) {
        const now = Date.now()
        
        // Convert live rows to standard format
        const liveRows = (qcLiveRes.data || []).filter(r => {
          const refTime = r.updated_at
          if (!refTime) return false
          return now - new Date(refTime).getTime() < EXPIRY_MS
        }).map(r => {
          const values = r.values || {}
          return {
            id: r.id,
            uid: r.uid,
            tab: r.tab,
            batch_no: r.batch_no || values.batch_no || '',
            date: r.date || values.date || '',
            dryer: values.dryer || '',  // FG dryer comes from values
            grade: r.grade || values.grade || '',
            material: r.material || values.material || '',  // RM material
            product: r.product || values.product || '',  // FG product
            values: values,
            saved: r.saved_at ? true : false,
            saved_at: r.saved_at,
            updated_at: r.updated_at,
          }
        })
        
        // Convert saved rows to standard format (map quality_control_records to qc_live_draft shape)
        const savedRows = (qcSavedRes.data || []).filter(r => {
          if (!r.created_at) return false
          return now - new Date(r.created_at).getTime() < EXPIRY_MS
        }).map(r => {
          const values = r.values || {}
          return {
            id: r.id,
            uid: null,  // saved records don't track operator uid
            tab: r.tab,
            batch_no: values.batch_no || '',
            date: r.date,
            dryer: values.dryer || '',
            grade: values.grade || '',
            values: { ...values, tested_by: r.tested_by || values.tested_by || '' },
            saved: true,
            saved_at: r.created_at,
            updated_at: r.created_at,
          }
        })
        
        console.log('[PA] Rows:', { live: liveRows.length, saved: savedRows.length })

        // Merge and deduplicate both live AND saved rows by tab-specific keys.
        // Multiple operators editing the same (batch_no, date, material) for RM
        // should produce ONE row in Production Activity, not separate rows.
        // The key determines uniqueness; keep the most recently updated version.
        const dedupMap = new Map()
        const finalRows = []
        
        // Helper to generate tab-specific dedup key
        const makeKey = (r) => {
          if (r.tab === 'rm') {
            return `${r.tab}|${String(r.batch_no||'').trim()}|${String(r.date||'').trim()}|${String(r.material||'').trim()}`
          } else if (r.tab === 'ip') {
            return `${r.tab}|${String(r.batch_no||'').trim()}|${String(r.date||'').trim()}`
          } else if (r.tab === 'fg') {
            const vals = r.values || {}
            return `${r.tab}|${String(r.batch_no||'').trim()}|${String(r.date||'').trim()}|${String(vals.grade||'').trim()}|${String(vals.product||'').trim()}|${String(r.dryer||'').trim()}`
          } else {
            return `${r.tab}|${String(r.batch_no||'').trim()}|${String(r.date||'').trim()}|${String(r.dryer||'').trim()}`
          }
        }
        
        // Process both live and saved rows, deduplicating by key.
        // Keep the most recently updated version.
        const allRows = [...liveRows, ...savedRows]
        
        // Log first few rows for debugging
        console.log('[PA] Sample live rows:', liveRows.slice(0, 3).map(r => ({
          tab: r.tab,
          batch_no: r.batch_no,
          date: r.date,
          material: r.material,
          uid: r.uid,
          key: makeKey(r)
        })))
        
        allRows.forEach(r => {
          const key = makeKey(r)
          const existing = dedupMap.get(key)
          
          if (!existing) {
            // First time seeing this key
            dedupMap.set(key, r)
            finalRows.push(r)
          } else {
            // Key exists; keep the most recently updated
            const existingTime = new Date(existing.updated_at).getTime()
            const currentTime = new Date(r.updated_at).getTime()
            
            if (currentTime > existingTime) {
              // Replace with newer version
              const idx = finalRows.indexOf(existing)
              if (idx >= 0) finalRows[idx] = r
              dedupMap.set(key, r)
            }
          }
        })
        
        console.log('[PA] Final:', finalRows.length, 'rows (dedup from', liveRows.length, 'live +', savedRows.length, 'saved)')
        console.log('[PA] Dedup keys:', Array.from(dedupMap.keys()).slice(0, 5))
        setQcRows(finalRows)
      }
    } catch (err) {
      console.error('QC fetch error:', err)
      setQcRows([])
    }

    setLastUpdated(new Date())
    setLoading(false)
  }, [])

  useEffect(() => {
    fetchRows()
    if (!supabaseReady || !supabase) return

    const channel = supabase
      .channel('production_activity')
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'dryer_hourly_draft' }, () => fetchRows())
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'dryer_logs' }, () => fetchRows())
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'qc_live_draft'   }, () => fetchRows())
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'quality_control_records' }, () => fetchRows())
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'operator_shared_draft'       }, () => fetchRows())
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'slurry_operator_job_cards'   }, () => fetchRows())
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'slurry_operator_motor_amp'   }, () => fetchRows())
      .subscribe()
    channelRef.current = channel

    const timer = setInterval(() => { setTick(t => t + 1); fetchRows() }, 60 * 1000)
    return () => {
      clearInterval(timer)
      if (channelRef.current) supabase.removeChannel(channelRef.current)
      channelRef.current = null
    }
  }, [fetchRows])

  const TAB_LABEL = { rm: 'Raw Material', ip: 'In-Process', fg: 'Finished Goods' }
  const GRADE_LABELS = {
    export: 'UPL Export', omri: 'UPL OMRI', colour: 'Colour', normal: 'Normal',
    sumitomo: 'SUMITOMO', hemani_v: 'HEMANI V', lohiya: 'LOHIYA', adama: 'ADAMA',
    biostadt: 'BIOSTADT', sanaca: 'Sanaca Dubai', villacrop: 'Villa Crop',
    yellowstone: 'CropSure', pratasha: 'Pratasha', haychem: 'Haychem',
    farmalinx: 'Farmalinx', mcdonald: 'McDonald', iffco: 'IFFCO',
  }
  const gradeLabel = g => GRADE_LABELS[g] || (g || 'Normal')

  // Helper: check if IP record has actual QC data (not just metadata)
  const hasIpQcData = (values) => {
    if (!values || typeof values !== 'object') return false
    // Iterate through all keys in values
    // Skip: tested_by, batch_no, date, time, brand, dryer (metadata fields)
    // If any other key has a non-empty value, it means there's QC data
    for (const [key, val] of Object.entries(values)) {
      if (!key) continue
      // Skip metadata fields
      if (['tested_by', 'batch_no', 'date', 'time', 'brand', 'dryer'].includes(key)) continue
      // Skip empty/undefined values
      if (val === undefined || val === null || val === '') continue
      // If we reach here, there's a non-empty value (QC data)
      return true
    }
    return false
  }

  // Helper: check if FG record has actual QC data (not just metadata)
  const hasFgQcData = (values) => {
    if (!values || typeof values !== 'object') return false
    for (const [key, val] of Object.entries(values)) {
      if (!key) continue
      // Skip FG metadata fields
      if (['tested_by', 'batch_no', 'date', 'dryer', 'product', 'grade', 'time', 'brand', 'fg_susp_sample_time', 'fg_susp_bag_no'].includes(key)) continue
      if (val === undefined || val === null || val === '') continue
      // For arrays, check if they have actual content
      if (Array.isArray(val)) {
        if (val.length === 0) continue
        // If array has objects, check if any have non-empty values
        if (typeof val[0] === 'object') {
          const hasContent = val.some(item => {
            if (!item || typeof item !== 'object') return false
            return Object.values(item).some(v => v !== '' && v !== null && v !== undefined)
          })
          if (!hasContent) continue
        }
      }
      return true
    }
    return false
  }

  // Filter records: only show complete ones
  // For IP: Date + Batch No. + at least one QC value
  // For FG: Date + Batch No. + Grade + Dryer + Product + at least one QC value
  const qcFiltered = qcRows.filter(r => {
    if (r.tab === 'ip') {
      const hasDate = r.date && String(r.date).trim() !== ''
      const hasBatchNo = r.batch_no && String(r.batch_no).trim() !== ''
      const hasQcData = hasIpQcData(r.values)
      return hasDate && hasBatchNo && hasQcData
    } else if (r.tab === 'fg') {
      const values = r.values || {}
      const hasDate = r.date && String(r.date).trim() !== ''
      const hasBatchNo = r.batch_no && String(r.batch_no).trim() !== ''
      const hasGrade = values.grade && String(values.grade).trim() !== ''
      const hasDryer = values.dryer && String(values.dryer).trim() !== ''
      const hasProduct = values.product && String(values.product).trim() !== ''
      const hasQcData = hasFgQcData(values)
      return hasDate && hasBatchNo && hasGrade && hasDryer && hasProduct && hasQcData
    }
    return true  // No filter for RM
  })

  // Sort: unsaved (live) first, then saved; within each group newest updated_at first
  const qcSorted = [...qcFiltered].sort((a, b) => {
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
        {open.dryer && !loading && !error && dryerTableRows.length === 0 && (
          <div className="pa-status">No active Dryer Operator entries in the last 36 hours.</div>
        )}
        {open.dryer && dryerTableRows.length > 0 && (
          <div style={{ overflowX: 'auto', marginTop: 8 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
              <thead>
                <tr style={{ background: '#f5f0e8', textAlign: 'left' }}>
                  <th style={{ padding: '8px 10px', borderBottom: '2px solid #d4b483' }}>Dryer Name</th>
                  <th style={{ padding: '8px 10px', borderBottom: '2px solid #d4b483' }}>Date</th>
                  <th style={{ padding: '8px 10px', borderBottom: '2px solid #d4b483' }}>Operator</th>
                  <th style={{ padding: '8px 10px', borderBottom: '2px solid #d4b483' }}>Last Update</th>
                  <th style={{ padding: '8px 10px', borderBottom: '2px solid #d4b483' }}>Expires In</th>
                  <th style={{ padding: '8px 10px', borderBottom: '2px solid #d4b483' }}>Status</th>
                </tr>
              </thead>
              <tbody>
                {dryerTableRows.filter(r => {
                  // Apply 36h filter here
                  const refTime = r.last_saved_at ? new Date(r.last_saved_at).getTime() : null
                  if (!refTime) return true
                  return Date.now() - refTime < EXPIRY_MS
                }).map(r => {
                  const updatedAt = r.last_saved_at ? new Date(r.last_saved_at) : null
                  const expiresAt = updatedAt ? updatedAt.getTime() + EXPIRY_MS : null
                  const remainingMs = expiresAt ? expiresAt - Date.now() : null
                  const dryerLabel = DRYER_LABEL[r.dryer_type] || r.dryer_type
                  const isSaved = r.saved
                  return (
                    <tr
                      key={r.id}
                      style={{ borderBottom: '1px solid #ede5d0', background: isSaved ? '#fff' : '#fffbf2', cursor: 'pointer' }}
                      onClick={() => setModalDryerId(r.id)}
                    >
                      <td style={{ padding: '7px 10px' }}>
                        <span style={{ fontWeight: 600, color: '#7a4e1e' }}>{dryerLabel}</span>
                      </td>
                      <td style={{ padding: '7px 10px' }}>{r.log_date ? formatDate(r.log_date) : '—'}</td>
                      <td style={{ padding: '7px 10px' }}>{r.operator_name || '—'}</td>
                      <td style={{ padding: '7px 10px', whiteSpace: 'nowrap' }}>{updatedAt ? stamp12hr(updatedAt) : '—'}</td>
                      <td style={{ padding: '7px 10px', whiteSpace: 'nowrap', color: remainingMs !== null && remainingMs < 60 * 60 * 1000 ? '#c0392b' : '#555', fontWeight: remainingMs !== null && remainingMs < 60 * 60 * 1000 ? 600 : 400 }}>
                        {remainingMs !== null ? formatRemaining(remainingMs) : '—'}
                      </td>
                      <td style={{ padding: '7px 10px' }}>
                        {isSaved
                          ? <span style={{ color: '#2a7a2a', fontWeight: 600 }}>✅ Saved</span>
                          : <span style={{ color: '#b85c00', fontWeight: 600 }}>✏️ In Progress</span>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* ── Block 2: Quality Control ── */}
      <section className="pa-block pa-block-qc">
        <BlockTitle open={open.qc} onClick={() => toggle('qc')}>Quality Control Record</BlockTitle>
        {open.qc && !loading && qcSorted.length === 0 && (
          <div className="pa-status">No active Quality Control entries in the last 36 hours.</div>
        )}
        {open.qc && qcSorted.length > 0 && (
          <div style={{ overflowX: 'auto', marginTop: 8 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
              <thead>
                <tr style={{ background: '#f5f0e8', textAlign: 'left' }}>
                  <th style={{ padding: '8px 10px', borderBottom: '2px solid #d4b483' }}>Tab</th>
                  <th style={{ padding: '8px 10px', borderBottom: '2px solid #d4b483' }}>Batch No.</th>
                  <th style={{ padding: '8px 10px', borderBottom: '2px solid #d4b483' }}>Date</th>
                  <th style={{ padding: '8px 10px', borderBottom: '2px solid #d4b483' }}>Grade / Material</th>
                  <th style={{ padding: '8px 10px', borderBottom: '2px solid #d4b483' }}>Tested By</th>
                  <th style={{ padding: '8px 10px', borderBottom: '2px solid #d4b483' }}>Last Update</th>
                  <th style={{ padding: '8px 10px', borderBottom: '2px solid #d4b483' }}>Expires In</th>
                  <th style={{ padding: '8px 10px', borderBottom: '2px solid #d4b483' }}>Status</th>
                </tr>
              </thead>
              <tbody>
                {qcSorted.map(r => {
                  const v = r.values || {}
                  const updatedAt = r.updated_at ? new Date(r.updated_at) : null
                  const savedAt   = r.saved_at   ? new Date(r.saved_at)   : null
                  const displayTime = r.saved ? savedAt : updatedAt
                  const isSaved = !!r.saved
                  const refTime = r.saved ? (savedAt || updatedAt) : updatedAt
                  const expiresAt = refTime ? refTime.getTime() + EXPIRY_MS : null
                  const remainingMs = expiresAt ? expiresAt - Date.now() : null
                  const gradeOrMaterial = r.tab === 'fg'
                    ? gradeLabel(v.grade || r.grade)
                    : r.tab === 'rm'
                    ? (v.material || v.selected || '—')
                    : '—'
                  return (
                    <tr
                      key={r.id}
                      style={{ borderBottom: '1px solid #ede5d0', background: isSaved ? '#fff' : '#fffbf2', cursor: 'pointer' }}
                      onClick={() => setModalQcId(r.id)}
                    >
                      <td style={{ padding: '7px 10px' }}>
                        <span style={{ fontWeight: 600, color: '#7a4e1e' }}>{TAB_LABEL[r.tab] || r.tab}</span>
                      </td>
                      <td style={{ padding: '7px 10px' }}>{r.batch_no || v.batch_no || '—'}</td>
                      <td style={{ padding: '7px 10px' }}>{v.date ? formatDate(v.date) : (r.date ? formatDate(r.date) : '—')}</td>
                      <td style={{ padding: '7px 10px' }}>{gradeOrMaterial}</td>
                      <td style={{ padding: '7px 10px' }}>{v.tested_by}</td>
                      <td style={{ padding: '7px 10px', whiteSpace: 'nowrap' }}>{displayTime ? stamp12hr(displayTime) : '—'}</td>
                      <td style={{ padding: '7px 10px', whiteSpace: 'nowrap', color: remainingMs !== null && remainingMs < 60 * 60 * 1000 ? '#c0392b' : '#555', fontWeight: remainingMs !== null && remainingMs < 60 * 60 * 1000 ? 600 : 400 }}>
                        {remainingMs !== null ? formatRemaining(remainingMs) : '—'}
                      </td>
                      <td style={{ padding: '7px 10px' }}>
                        {isSaved
                          ? <span style={{ color: '#2a7a2a', fontWeight: 600 }}>✅ Saved</span>
                          : <span style={{ color: '#b85c00', fontWeight: 600 }}>✏️ In Progress</span>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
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

      {/* ── Dryer Detail Modal ── */}
      {modalDryerId && (() => {
        const r = dryerTableRows.find(row => row.id === modalDryerId)
        if (!r) return null
        const updatedAt = r.last_saved_at ? new Date(r.last_saved_at) : null
        const dryerLabel = DRYER_LABEL[r.dryer_type] || r.dryer_type
        const isSaved = r.saved
        
        return (
          <div style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(0, 0, 0, 0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
            padding: '20px'
          }}>
            <div style={{
              background: '#fff',
              borderRadius: '12px',
              width: '95%',
              maxWidth: '1400px',
              maxHeight: '90vh',
              display: 'flex',
              flexDirection: 'column',
              boxShadow: '0 10px 40px rgba(0, 0, 0, 0.3)'
            }}>
              {/* Modal Header */}
              <div style={{
                padding: '16px 20px',
                borderBottom: '1px solid #e0dbd4',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexShrink: 0
              }}>
                <div>
                  <div style={{ fontSize: '16px', fontWeight: '700', color: '#2d2d2d' }}>
                    {dryerLabel} — {formatDate(r.log_date)}
                  </div>
                  <div style={{ fontSize: '12px', color: '#888', marginTop: '4px' }}>
                    {isSaved ? '✅ Saved Record' : '✏️ Live — Still Being Filled'}
                    {' · Last Update: '}{updatedAt ? stamp12hr(updatedAt) : '—'}
                    {' · Operator: '}{r.operator_name || '—'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setModalDryerId(null)}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    fontSize: '24px',
                    cursor: 'pointer',
                    color: '#999'
                  }}
                >
                  ✕
                </button>
              </div>

              {/* Modal Content */}
              <div style={{ flex: 1, overflow: 'auto', padding: '16px' }}>
                {r.log_rows && Array.isArray(r.log_rows) && r.log_rows.length > 0 ? (
                  <ActivityTable group={{
                    dryerType: r.dryer_type,
                    date: r.log_date,
                    hours: (() => {
                      const h = {}
                      r.log_rows.forEach((row, idx) => {
                        if (!row) return
                        const hourKey = row.hour || (idx < TIME_SLOTS.length ? TIME_SLOTS[idx] : null)
                        if (hourKey) {
                          let formattedTs = ''
                          if (row.last_saved_at) {
                            try {
                              const tsDate = new Date(row.last_saved_at)
                              formattedTs = tsDate.toLocaleTimeString('en-IN', {
                                hour: '2-digit',
                                minute: '2-digit',
                                second: '2-digit',
                                hour12: true,
                                timeZone: 'Asia/Kolkata'
                              })
                            } catch (e) {
                              formattedTs = row.timestamp || ''
                            }
                          } else if (row.timestamp) {
                            formattedTs = row.timestamp
                          }
                          
                          h[hourKey] = {
                            ...row,
                            hour: hourKey,
                            timestamp: formattedTs
                          }
                        }
                      })
                      return h
                    })(),
                    batchNo: (r.log_rows && r.log_rows[0] && r.log_rows[0].batch_no) || '',
                    shift: (r.log_rows && r.log_rows[0] && r.log_rows[0].shift) || '',
                    lastSavedAt: r.last_saved_at,
                  }} />
                ) : (
                  <div style={{ color: '#999', fontSize: 14, padding: '32px', textAlign: 'center' }}>
                    {isSaved ? 'No hourly data available.' : 'Data is being entered. Save the record to view the full hourly table.'}
                  </div>
                )}
              </div>
            </div>
          </div>
        )
      })()}

      {/* ── QC Detail Modal ── */}
      {modalQcId && (() => {
        const r = qcSorted.find(row => row.id === modalQcId)
        if (!r) return null
        const v = r.values || {}
        const updatedAt = r.updated_at ? new Date(r.updated_at) : null
        const savedAt = r.saved_at ? new Date(r.saved_at) : null
        const displayTime = r.saved ? savedAt : updatedAt
        const isSaved = !!r.saved
        const tabLabel = TAB_LABEL[r.tab] || r.tab
        const gradeOrMaterial = r.tab === 'fg'
          ? gradeLabel(v.grade || r.grade)
          : r.tab === 'rm'
          ? (v.material || v.selected || '—')
          : '—'
        
        return (
          <div style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(0, 0, 0, 0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 999,
            padding: '20px'
          }}>
            <div style={{
              background: '#fff',
              borderRadius: '12px',
              width: '95%',
              maxWidth: '1400px',
              maxHeight: '90vh',
              display: 'flex',
              flexDirection: 'column',
              boxShadow: '0 10px 40px rgba(0, 0, 0, 0.3)'
            }}>
              {/* Modal Header */}
              <div style={{
                padding: '16px 20px',
                borderBottom: '1px solid #e0dbd4',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexShrink: 0
              }}>
                <div>
                  <div style={{ fontSize: '16px', fontWeight: '700', color: '#2d2d2d' }}>
                    {tabLabel} — {gradeOrMaterial}
                  </div>
                  <div style={{ fontSize: '12px', color: '#888', marginTop: '4px' }}>
                    {isSaved ? '✅ Saved Record' : '✏️ Live — Still Being Filled'}
                    {' · Last Update: '}{displayTime ? stamp12hr(displayTime) : '—'}
                    {' · Tested By: '}{v.tested_by}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setModalQcId(null)}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    fontSize: '24px',
                    cursor: 'pointer',
                    color: '#999'
                  }}
                >
                  ✕
                </button>
              </div>

              {/* Modal Content */}
              <div style={{ flex: 1, overflow: 'auto', padding: '16px' }}>
                <QcRecordView record={{
                  id:         r.id,
                  tab:        r.tab,
                  tested_by:  v.tested_by || null,
                  values:     v,
                  created_at: r.saved_at || r.updated_at,
                }} />
              </div>
            </div>
          </div>
        )
      })()}
    </div>
  )
}

