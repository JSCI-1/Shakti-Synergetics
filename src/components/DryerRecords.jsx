import React, { useState, useEffect, useCallback } from 'react'
import { supabase, supabaseReady } from '../supabaseClient'
import { computeDryerTotals } from '../utils/dryerTotals.js'
import DryerFieldHistory, { hasFieldHistory } from './DryerFieldHistory.jsx'
import { mergeHistoryByTs } from './dryerHistory.js'
import { Bags25TotalCell, Bags5010TotalCell, KgTotalCell, TotalsLeadCell } from './DryerTotalCell.jsx'
import './DryerRecords.css'
import './DryerSection.css'

// ─────────────────────────────────────────────────────────────
// Constants — mirrors DryerSection.jsx
// ─────────────────────────────────────────────────────────────

const TIME_SLOTS = [
  '08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00',
  '16:00', '17:00', '18:00', '19:00', '20:00', '21:00', '22:00', '23:00',
  '00:00', '01:00', '02:00', '03:00', '04:00', '05:00', '06:00', '07:00',
]

const CAL_SENSORS = [
  { key: 'inlet',   label: 'Inlet',   labelHi: 'इनलेट'       },
  { key: 'outlet',  label: 'Outlet',  labelHi: 'आउटलेट'      },
  { key: 'ifbd',    label: 'IFBD',    labelHi: 'आईएफबीडी'    },
  { key: 'fbd',     label: 'FBD',     labelHi: 'एफबीडी'      },
  { key: 'chamber', label: 'Chamber', labelHi: 'चैम्बर'       },
]

const BLOWERS = [
  { label: 'ID Blower', labelHi: 'आईडी ब्लोअर', dp: 'id_blower_dp', mr: 'id_blower_mr' },
  { label: 'FD Blower', labelHi: 'एफडी ब्लोअर', dp: 'fd_blower_dp', mr: 'fd_blower_mr' },
  { label: 'IFBD',      labelHi: 'आईएफबीडी',    dp: 'chamber_dp',   mr: 'chamber_mr'   },
  { label: 'FBD %',     labelHi: 'एफबीडी %',    dp: 'fbd_pct_dp',   mr: 'fbd_pct_mr'   },
]

const MAINTENANCE_OPTIONS = [
  { key: 'shifter_screen', label: 'Shifter-Screen Cleaning' },
  { key: 'atomizer_water', label: 'Running the Atomizer on Water' },
]

// ─────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────

function formatDate(d) {
  if (!d) return '—'
  const [y, m, day] = d.split('-')
  if (!y) return d
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
  return `${day} ${months[parseInt(m, 10) - 1]} ${y}`
}

function formatSavedAt(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  return d.toLocaleString('en-IN', {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: true,
    timeZone: 'Asia/Kolkata',
  })
}

function getRow(record, i) {
  const rows = Array.isArray(record.log_rows) ? record.log_rows : []
  const r = rows[i]
  if (!r || typeof r !== 'object') return {}
  return r
}

function buildEventsTrail(events, fallbackTs, lastSavedAt) {
  // Priority 1: Display events (edit history with timestamps)
  if (Array.isArray(events) && events.length > 0) {
    return events.map((e, idx) => {
      const label = idx === 0 ? 'Original' : `Edited`
      const ts = e && e.ts ? new Date(e.ts).toLocaleTimeString('en-IN', {
        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true,
        timeZone: 'Asia/Kolkata',
      }) : ''
      return ts ? `${label}: ${ts}` : label
    }).join('\n')
  }
  
  // Priority 2: Use the saved display timestamp (already formatted)
  // This is what DryerSection saved when the hourly row was stored
  if (fallbackTs && typeof fallbackTs === 'string' && fallbackTs.trim()) {
    return fallbackTs
  }
  
  // Priority 3: Try to format lastSavedAt ISO string as fallback
  if (lastSavedAt && typeof lastSavedAt === 'string') {
    try {
      const d = new Date(lastSavedAt)
      if (!Number.isNaN(d.getTime())) {
        return d.toLocaleTimeString('en-IN', {
          hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true,
          timeZone: 'Asia/Kolkata',
        })
      }
    } catch (e) {
      // Fall through
    }
  }
  
  return ''
}

const PAGE_SIZE = 30

// ─────────────────────────────────────────────────────────────
// ReadonlyCell — single table cell (read-only value display)
// ─────────────────────────────────────────────────────────────
// Out-of-limit underline — same look as Production Activity (.pa-cell-caution).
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
  // 'high' | 'low' when the value was outside the limit at save time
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
      {/* previous values + their times, as on the entry form */}
      {hasHist && <DryerFieldHistory row={row} field={field} />}
    </td>
  )
}

// ─────────────────────────────────────────────────────────────
// ReadonlyLogTable — the full 24-row hourly table
// ─────────────────────────────────────────────────────────────
function ReadonlyLogTable({ record }) {
  // Totals over all 24 hours, computed from the saved hourly rows (works for
  // older records too, which have no stored totals).
  const totals = computeDryerTotals(TIME_SLOTS.map((_, i) => getRow(record, i)))
  return (
    <div className="dr-table-section">
      <div className="dr-table-scroll">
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
              const row = getRow(record, i)
              const hasSaved = !!row.saved || !!row.timestamp
              
              // Generate timestamp from __ts data if timestamp field is empty
              let displayTimestamp = row.timestamp || ''
              if (!displayTimestamp && row.__ts && typeof row.__ts === 'object') {
                // Get the first available ISO timestamp from __ts
                const isoTimestamps = Object.values(row.__ts).filter(ts => typeof ts === 'string' && ts)
                if (isoTimestamps.length > 0) {
                  try {
                    const tsDate = new Date(isoTimestamps[0])
                    if (!Number.isNaN(tsDate.getTime())) {
                      displayTimestamp = tsDate.toLocaleTimeString('en-IN', {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                        hour12: true,
                        timeZone: 'Asia/Kolkata',
                      })
                    }
                  } catch (e) {
                    // Fallback to empty
                  }
                }
              }
              
              const trail = buildEventsTrail(row.__events, displayTimestamp, row.last_saved_at)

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
                    {row.timestamp && typeof row.timestamp === 'string' && row.timestamp.trim()
                      ? <span className="dr-ts-badge" style={{ whiteSpace: 'pre-line' }}>{row.timestamp}</span>
                      : trail && typeof trail === 'string' && trail.trim()
                      ? <span className="dr-ts-badge" style={{ whiteSpace: 'pre-line' }}>{trail}</span>
                      : <span className="dr-ts-empty">—</span>}
                  </td>
                </tr>
              )
            })}
          </tbody>

          {/* Totals row (all 24 hours): bag counts under the two "No. of Bag Per
              Hours" columns, Kg./Hour Production under its column.
              13 columns before the bags (Time … Batch No.), 7 after Kg./Hour. */}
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
  )
}

// ─────────────────────────────────────────────────────────────
// RecordDetail — full read-only log sheet view
// ─────────────────────────────────────────────────────────────
// Edit history (and out-of-limit flags) for a saved record. A record's log_rows already carry each
// hour's __hist / __events when they were saved with it; for older records whose
// log_rows lack them, the per-hour saves in dryer_hourly_draft (same dryer +
// date) still hold the history — merge it in (union, deduped by time + value).
// Flat values always stay those of the saved record.
function useRecordWithHistory(record) {
  const [merged, setMerged] = useState(record)
  useEffect(() => {
    setMerged(record)
    if (!supabaseReady || !supabase || !record || !record.date || !record.dryer_type) return
    let cancelled = false
    ;(async () => {
      try {
        const { data, error } = await supabase
          .from('dryer_hourly_draft')
          .select('hour, values, last_saved_at')
          .eq('dryer_type', record.dryer_type)
          .eq('log_date', record.date)
        if (cancelled || error || !Array.isArray(data) || data.length === 0) return
        // latest save per hour
        const byHour = {}
        data.forEach(d => {
          const prev = byHour[d.hour]
          const t = d.last_saved_at ? new Date(d.last_saved_at).getTime() : 0
          const pt = prev && prev.last_saved_at ? new Date(prev.last_saved_at).getTime() : -1
          if (!prev || t >= pt) byHour[d.hour] = d
        })
        const rows = Array.isArray(record.log_rows) ? record.log_rows : []
        let changed = false
        const nextRows = TIME_SLOTS.map((slot, i) => {
          const r = rows[i] && typeof rows[i] === 'object' ? rows[i] : {}
          const d = byHour[slot]
          if (!d || !d.values || typeof d.values !== 'object') return r
          let out = r
          const hasDraftHist = d.values.__hist && typeof d.values.__hist === 'object'
            && Object.keys(d.values.__hist).length > 0
          if (hasDraftHist) { out = mergeHistoryByTs(d.values, out); changed = true }
          // out-of-limit flags: use the per-hour save's when the log row has none
          const draftCaut = d.values.__cautions
          const rowCaut = out.__cautions
          if (draftCaut && typeof draftCaut === 'object' && Object.keys(draftCaut).length > 0
              && !(rowCaut && typeof rowCaut === 'object' && Object.keys(rowCaut).length > 0)) {
            out = { ...out, __cautions: draftCaut }
            changed = true
          }
          return out
        })
        if (changed && !cancelled) setMerged({ ...record, log_rows: nextRows })
      } catch { /* history is display-only — never block the record view */ }
    })()
    return () => { cancelled = true }
  }, [record])
  return merged
}

// True when the record was saved with Startup / Packed Production split by bag size.
const PROD_SPLIT_KEYS = ['startup_25', 'startup_50', 'packed_production_25', 'packed_production_50']
function hasProdSplit(record) {
  return PROD_SPLIT_KEYS.some(k =>
    [record[`${k}_bags`], record[`${k}_qty`], record[k]].some(v => v !== null && v !== undefined && v !== ''))
}

function RecordDetail({ record: savedRecord, onBack }) {
  const record = useRecordWithHistory(savedRecord)
  const dryerLabel  = record.dryer_type === 'new' ? 'New Dryer' : 'Old Dryer'
  const dryerLabelHi = record.dryer_type === 'new' ? 'नया ड्रायर' : 'पुराना ड्रायर'

  // calibration_sensors from DB: { inlet: { temp, sensor }, … }
  const calSensors = (record.calibration_sensors && typeof record.calibration_sensors === 'object')
    ? record.calibration_sensors : {}

  const totalProduction = record.total_production ?? (
    (parseFloat(record.fine_powder) || 0) +
    (parseFloat(record.crust_papadi) || 0) +
    (parseFloat(record.startup) || 0) +
    (parseFloat(record.packed_production) || 0)
  )

  return (
    <div className="dr-form-wrapper drec-readonly-wrapper">

      {/* ── Title bar ── */}
      <div className="dr-title-bar">
        <button type="button" className="dr-back-btn" onClick={onBack}>
          ← Back / वापस
        </button>
        <div className="dr-title-main">
          {dryerLabel} — LOG SHEET /{' '}
          <span className="dr-title-hi">{dryerLabelHi} — लॉग शीट</span>
        </div>
        <span className="drec-readonly-badge">View Only</span>
      </div>

      {/* ── Meta bar ── */}
      <div className="dr-meta-bar">
        <div className="dr-meta-field">
          <label className="dr-label">Date / <span className="dr-label-hi">तारीख</span></label>
          <div className="dr-input drec-meta-display">{formatDate(record.date)}</div>
        </div>
        <div className="dr-meta-field">
          <label className="dr-label">Saved At / <span className="dr-label-hi">सहेजा गया</span></label>
          <div className="dr-input drec-meta-display">{formatSavedAt(record.created_at)}</div>
        </div>
      </div>

      {/* ── Hourly log table ── */}
      <ReadonlyLogTable record={record} />

      {/* ── Blower bar ── */}
      <div className="dr-blower-bar">
        {BLOWERS.map(b => (
          <div key={b.label} className="dr-blower-card">
            <div className="dr-blower-title">
              {b.label}<br /><span className="dr-blower-hi">{b.labelHi}</span>
            </div>
            <div className="dr-blower-row">
              <span className="dr-blower-sub">DP</span>
              <div className="dr-input dr-input-sm drec-meta-display">{record[b.dp] || '—'}</div>
            </div>
            <div className="dr-blower-row">
              <span className="dr-blower-sub">MR</span>
              <div className="dr-input dr-input-sm drec-meta-display">{record[b.mr] || '—'}</div>
            </div>
          </div>
        ))}
      </div>

      {/* ── Footer bar ── */}
      <div className="dr-footer-bar">

        {/* Calibration */}
        <div className="dr-footer-field dr-footer-cal">
          <label className="dr-label">
            Calibration Due Date / <span className="dr-label-hi">कैलिब्रेशन तारीख</span>
          </label>
          <div className="dr-input drec-meta-display" style={{ marginBottom: 8 }}>
            {record.calibration_due ? formatDate(record.calibration_due) : '—'}
          </div>

          <details className="dr-cal-details" open>
            <summary className="dr-cal-summary">
              Sensor Calibration Values / <span style={{ fontWeight: 400, fontSize: 11 }}>सेंसर कैलिब्रेशन मान</span>
            </summary>
            <table className="dr-cal-table">
              <thead>
                <tr>
                  <th></th>
                  <th>Temperature / <span className="dr-hi">तापमान</span></th>
                  <th>Sensor Value / <span className="dr-hi">सेंसर मान</span></th>
                </tr>
              </thead>
              <tbody>
                {CAL_SENSORS.map(s => {
                  const sData = calSensors[s.key] || {}
                  return (
                    <tr key={s.key}>
                      <td className="dr-cal-label">{s.label}<br /><span className="dr-hi">{s.labelHi}</span></td>
                      <td><div className="dr-input dr-cal-input drec-meta-display">{sData.temp || '—'}</div></td>
                      <td><div className="dr-input dr-cal-input drec-meta-display">{sData.sensor || '—'}</div></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </details>
        </div>

        {/* Total Production — per part: No. of Bags × Quantity = Total */}
        <div className="dr-footer-field dr-footer-total">
          <label className="dr-label">
            Total Production of the Day (kg) / <span className="dr-label-hi">दिन का कुल उत्पादन</span>
          </label>
          <div className="dr-prod-grid">
            <div className="dr-prod-head">
              <span className="dr-prod-head-name" />
              <span className="dr-prod-head-cell">No. of Bags</span>
              <span className="dr-prod-head-cell">Quantity (kg)</span>
              <span className="dr-prod-head-cell">Total (kg)</span>
            </div>
            {[
              ['Fine Powder', 'fine_powder'],
              ['Crust (Papadi)', 'crust_papadi'],
              // Records saved with the bag-size split show the four split rows;
              // older records (no split saved) keep the single Startup / Packed rows.
              ...(hasProdSplit(record)
                ? [
                    ['Startup – 25 kg', 'startup_25'],
                    ['Startup – 50/1000 kg', 'startup_50'],
                    ['Packed Production – 25 kg', 'packed_production_25'],
                    ['Packed Production – 50/1000 kg', 'packed_production_50'],
                  ]
                : [
                    ['Startup', 'startup'],
                    ['Packed Production', 'packed_production'],
                  ]),
            ].map(([label, key]) => (
              <div className="dr-prod-row" key={key}>
                <span className="dr-prod-name">{label}</span>
                <span className="dr-prod-cap" aria-hidden="true">No. of Bags</span>
                <span className="dr-prod-cap" aria-hidden="true">Quantity (kg)</span>
                <span className="dr-prod-cap" aria-hidden="true">Total (kg)</span>
                <div className="dr-prod-input drec-total-display">{record[`${key}_bags`] ?? '—'}</div>
                <div className="dr-prod-input drec-total-display">{record[`${key}_qty`] ?? '—'}</div>
                <div className="dr-prod-input dr-prod-total drec-total-display">{record[key] ?? '0'}</div>
              </div>
            ))}
          </div>
          <div className="dr-prod-sum">
            <span className="dr-prod-sum-label">Total Production of the Day (kg)</span>
            <span className="dr-total-result-value">
              {(parseFloat(totalProduction) || 0).toFixed(2)}
            </span>
          </div>
        </div>

        {/* Incharge */}
        <div className="dr-footer-field">
          <label className="dr-label">Incharge / <span className="dr-label-hi">इंचार्ज</span></label>
          <div className="dr-input drec-meta-display">{record.incharge || '—'}</div>
        </div>

        {/* Operator */}
        <div className="dr-footer-field">
          <label className="dr-label">Operator / <span className="dr-label-hi">ऑपरेटर</span></label>
          <div className="dr-input drec-meta-display">{record.operator || '—'}</div>
        </div>
      </div>
    </div>
  )
}

// ─────────────────────────────────────────────────────────────
// RecordCard — compact list card
// ─────────────────────────────────────────────────────────────
function RecordCard({ record, onClick }) {
  const dryerLabel = record.dryer_type === 'new' ? 'New Dryer' : 'Old Dryer'
  const rows = Array.isArray(record.log_rows) ? record.log_rows : []
  const filledHours = rows.filter(r => {
    if (!r) return false
    const skip = new Set(['timestamp','saved','__ts','__hist','__events','__last_saved_at','maintenance','operator_name'])
    return Object.keys(r).some(k => !skip.has(k) && (r[k] ?? '').toString().trim() !== '')
  }).length
  
  const isInProgress = record.status === 'in_progress'
  const statusColor = isInProgress ? '#ff9800' : '#4caf50'
  const statusLabel = isInProgress ? '🔄 In Progress' : '✅ Saved'

  return (
    <button type="button" className="drec-card" onClick={() => onClick(record)}>
      <div className="drec-card-top">
        <span className="drec-card-dryer">{dryerLabel}</span>
        <span className="drec-card-date">{formatDate(record.date)}</span>
        <span style={{ marginLeft: 'auto', fontSize: '12px', fontWeight: 600, color: statusColor, display: 'flex', alignItems: 'center', gap: '4px' }}>
          {statusLabel}
        </span>
      </div>
      <div className="drec-card-meta">
        {record.operator && <span className="drec-card-chip">👤 {record.operator}</span>}
        {record.batch_no  && <span className="drec-card-chip">📋 {record.batch_no}</span>}
        {record.total_production != null && (
          <span className="drec-card-chip">⚖️ {record.total_production} kg</span>
        )}
        {filledHours > 0 && (
          <span className="drec-card-chip">{filledHours}/24 hrs</span>
        )}
      </div>
      <div className="drec-card-saved">{isInProgress ? 'Last Update' : 'Saved'}: {formatSavedAt(record.created_at)}</div>
    </button>
  )
}

// ─────────────────────────────────────────────────────────────
// DryerRecords — main component
// ─────────────────────────────────────────────────────────────
export default function DryerRecords() {
  const [records,      setRecords]      = useState([])
  const [loading,      setLoading]      = useState(true)
  const [error,        setError]        = useState('')
  const [selected,     setSelected]     = useState(null)
  const [dryerFilter,  setDryerFilter]  = useState('all')
  const [dateFilter,   setDateFilter]   = useState('')
  const [page,         setPage]         = useState(0)

  const fetchRecords = useCallback(async () => {
    if (!supabaseReady || !supabase) {
      setError('Database not configured.')
      setLoading(false)
      return
    }
    setLoading(true)
    setError('')
    try {
      const recordMap = new Map()
      
      // Fetch in-progress records from dryer_hourly_draft (most recent by date/dryer)
      const draftRes = await supabase
        .from('dryer_hourly_draft')
        .select('dryer_type, log_date, operator, last_saved_at')
        .order('log_date', { ascending: false })
      
      if (draftRes.data && Array.isArray(draftRes.data)) {
        const byKey = new Map()
        draftRes.data.forEach(d => {
          if (!d.dryer_type || !d.log_date) return
          const key = `${d.dryer_type}|${d.log_date}`
          if (!byKey.has(key)) {
            byKey.set(key, {
              id: `draft_${d.dryer_type}_${d.log_date}`,
              created_at: d.last_saved_at,
              dryer_type: d.dryer_type,
              date: d.log_date,
              operator: d.operator || '',
              incharge: '',
              batch_no: '',
              total_production: null,
              log_rows: [],
              status: 'in_progress',
              __sortKey: 0,  // In progress comes first
            })
          }
        })
        byKey.forEach(r => recordMap.set(`${r.dryer_type}|${r.date}`, r))
      }
      
      // Fetch saved records from dryer_logs
      const { data, error: err } = await supabase
        .from('dryer_logs')
        .select('id, created_at, dryer_type, date, operator, incharge, batch_no, total_production, fine_powder_bags, fine_powder_qty, fine_powder, crust_papadi_bags, crust_papadi_qty, crust_papadi, startup_bags, startup_qty, startup, packed_production_bags, packed_production_qty, packed_production, startup_25_bags, startup_25_qty, startup_25, startup_50_bags, startup_50_qty, startup_50, packed_production_25_bags, packed_production_25_qty, packed_production_25, packed_production_50_bags, packed_production_50_qty, packed_production_50, id_blower_dp, id_blower_mr, fd_blower_dp, fd_blower_mr, chamber_dp, chamber_mr, fbd_pct_dp, fbd_pct_mr, calibration_due, calibration_sensors, log_rows')
        .order('created_at', { ascending: false })
        .limit(500)
      if (err) throw err
      
      // Add saved records (only if not already in progress)
      if (data && Array.isArray(data)) {
        data.forEach(r => {
          const key = `${r.dryer_type}|${r.date}`
          if (!recordMap.has(key)) {
            recordMap.set(key, {
              ...r,
              status: 'saved',
              __sortKey: 1,  // Saved comes after in progress
            })
          }
        })
      }
      
      // Convert to array and sort: in-progress first, then by created_at desc
      const sorted = Array.from(recordMap.values()).sort((a, b) => {
        if (a.__sortKey !== b.__sortKey) return a.__sortKey - b.__sortKey
        const ta = a.created_at ? new Date(a.created_at).getTime() : 0
        const tb = b.created_at ? new Date(b.created_at).getTime() : 0
        return tb - ta  // most recent first within each status
      })
      
      setRecords(sorted)
    } catch (e) {
      setError(e.message || 'Failed to load records.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { fetchRecords() }, [fetchRecords])

  const filtered = records.filter(r => {
    if (dryerFilter !== 'all' && r.dryer_type !== dryerFilter) return false
    if (dateFilter && (r.date || '') !== dateFilter) return false
    return true
  })

  const totalPages  = Math.ceil(filtered.length / PAGE_SIZE)
  const pageRecords = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)

  if (selected) {
    return <RecordDetail record={selected} onBack={() => setSelected(null)} />
  }

  return (
    <div className="drec-wrapper">

      {/* Dryer type filter */}
      <div className="drec-toolbar">
        <div className="drec-filter-bar">
          {[
            { key: 'all', label: 'All Dryers' },
            { key: 'new', label: 'New Dryer / नया ड्रायर' },
            { key: 'old', label: 'Old Dryer / पुराना ड्रायर' },
          ].map(f => (
            <button key={f.key} type="button"
              className={`drec-filter-btn ${dryerFilter === f.key ? 'drec-filter-active' : ''}`}
              onClick={() => { setDryerFilter(f.key); setPage(0) }}>
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Date filter */}
      <div className="drec-date-bar">
        <label className="drec-date-label">Filter by Date / तारीख:</label>
        <div className="drec-date-input-wrap">
          <input className="drec-date-input" type="date" value={dateFilter}
            onChange={e => { setDateFilter(e.target.value); setPage(0) }} />
          {dateFilter && (
            <button type="button" className="drec-date-clear"
              onClick={() => { setDateFilter(''); setPage(0) }}>✕ Clear</button>
          )}
        </div>
        {dateFilter && (
          <span className="drec-date-showing">Showing: {formatDate(dateFilter)}</span>
        )}
      </div>

      {!loading && !error && (
        <div className="drec-count">
          {filtered.length === 0 ? 'No records found'
            : `${filtered.length} record${filtered.length === 1 ? '' : 's'}`}
        </div>
      )}

      {loading && <div className="drec-msg">Loading records…</div>}
      {error && (
        <div className="drec-msg drec-msg-error">
          {error}
          <button className="drec-retry-btn" type="button" onClick={fetchRecords}>Retry</button>
        </div>
      )}

      {!loading && !error && (
        <>
          {pageRecords.length === 0
            ? <div className="drec-msg">No records match your filter.</div>
            : (
              <div className="drec-list">
                {pageRecords.map(r => (
                  <RecordCard key={r.id} record={r} onClick={setSelected} />
                ))}
              </div>
            )
          }
          {totalPages > 1 && (
            <div className="drec-pagination">
              <button type="button" className="drec-page-btn"
                disabled={page === 0} onClick={() => setPage(p => p - 1)}>‹ Prev</button>
              <span className="drec-page-label">Page {page + 1} of {totalPages}</span>
              <button type="button" className="drec-page-btn"
                disabled={page >= totalPages - 1} onClick={() => setPage(p => p + 1)}>Next ›</button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
