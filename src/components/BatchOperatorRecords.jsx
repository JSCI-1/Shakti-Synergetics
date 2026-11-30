import React, { useState, useEffect } from 'react'
import { supabase, supabaseReady } from '../supabaseClient'
import { formatDate } from '../utils/formatDate.js'
import './SlurryWrapper.css'
import './SlurrySection.css'
import './BatchTraceability.css'
import './SlurryConsumption.css'

/**
 * Admin-only, read-only viewer for saved Batch Operator records.
 * Uses the same tabs and styling as the Batch Operator entry screens
 * (Process Job Card, Batch Traceability Records, Slurry Consumption Report)
 * but never writes anything. Reads: process_job_cards, batch_traceability,
 * slurry_consumption.
 */

const TABS = [
  { key: 'process',      label: 'Process Job Card' },
  { key: 'traceability', label: 'Batch Traceability Records' },
  { key: 'consumption',  label: 'Slurry Consumption Report' },
]

const TANK_LABELS = {
  'Attrition-1st-1.6MT': '1st Attrition Mill — 1.6 MT',
  'Attrition-2nd-1.2MT': '2nd Attrition Mill — 1.2 MT',
  'HST-1st-8MT': 'HST 1st — 8 MT',
  'HST-2nd-6MT': 'HST 2nd — 6 MT',
  'HS-1(6000)': 'HS-1 (6000)',
  'HS-2(4000)': 'HS-2 (4000)',
  'HS-3(6000)': 'HS-3 (6000)',
  'NM(2000)': 'NM (2000)',
  LST1: 'LST 1', LST2: 'LST 2', 'LST1/2': 'LST 1/2',
}
const TOTAL_RUNNING_TANKS = [
  { key: 'total_hs1', label: 'HS-1 (6000 Lt.)' },
  { key: 'total_hs2', label: 'HS-2 (4000 Lt.)' },
  { key: 'total_hs3', label: 'HS-3 (6000 Lt.)' },
  { key: 'total_nm',  label: 'NM (2000 Lt.)'   },
]

const has  = v => v !== undefined && v !== null && String(v).trim() !== ''
const show = v => (has(v) ? String(v) : '—')
const tank = v => (has(v) ? (TANK_LABELS[v] || v) : '—')

// Stored "HH:mm" → "hh:mm AM/PM"
function time12(v) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v || '').trim())
  if (!m) return show(v)
  const h = parseInt(m[1], 10)
  if (h > 23) return String(v)
  return `${String(h % 12 === 0 ? 12 : h % 12).padStart(2, '0')}:${m[2]} ${h >= 12 ? 'PM' : 'AM'}`
}

function fmtSavedAt(iso) {
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  return d.toLocaleString('en-IN', {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
    hour12: true, timeZone: 'Asia/Kolkata',
  })
}

function todayISO() { return new Date().toISOString().slice(0, 10) }

// Date picker + "saved on" note shared by all three tabs
function DateBar({ date, onChange, loading, savedAt, notFound }) {
  return (
    <>
      <div className="sl-meta-bar">
        <div className="sl-meta-field">
          <label className="sl-label">Date / <span className="sl-label-hi">तारीख</span></label>
          <input type="date" className="sl-input" value={date} max={todayISO()}
            onChange={e => e.target.value && onChange(e.target.value)} />
        </div>
        {loading && <div className="sl-meta-field" style={{ justifyContent: 'flex-end', color: '#888' }}>Loading…</div>}
      </div>
      {!loading && savedAt && (
        <div className="sl-success" style={{ margin: '8px 0' }}>
          🔒 Saved record for {formatDate(date)}{` (saved on ${fmtSavedAt(savedAt)})`} — view only / केवल देखने के लिए
        </div>
      )}
      {!loading && notFound && (
        <div className="sc-no-data" style={{ margin: '12px 0' }}>
          No record found for {formatDate(date)} / इस तारीख का कोई रिकॉर्ड नहीं मिला
        </div>
      )}
    </>
  )
}

// Latest saved date in a table that has a `date` column
async function latestDate(table) {
  const { data } = await supabase.from(table).select('date')
    .not('date', 'is', null).order('date', { ascending: false }).limit(1).maybeSingle()
  return data?.date || null
}

// ── Process Job Card ─────────────────────────────────────────────────────────
function JobCardRecord() {
  const [date, setDate] = useState('')
  const [rec, setRec] = useState(null)
  const [loading, setLoading] = useState(false)
  const [expanded, setExpanded] = useState({})

  useEffect(() => {
    if (!supabaseReady) return
    latestDate('process_job_cards').then(d => setDate(d || todayISO()))
  }, [])

  useEffect(() => {
    if (!supabaseReady || !date) return
    let cancelled = false
    setLoading(true)
    supabase.from('process_job_cards').select('*').eq('date', date)
      .order('created_at', { ascending: false }).limit(1).maybeSingle()
      .then(({ data }) => {
        if (cancelled) return
        setRec(data || null)
        setExpanded({})
        setLoading(false)
      })
    return () => { cancelled = true }
  }, [date])

  // Prefer the saved batch cards; fall back to grouping the flat input rows.
  let batches = []
  if (rec) {
    if (Array.isArray(rec.batches) && rec.batches.length) {
      batches = rec.batches.map((b, i) => ({
        id: b.id ?? i, batchNo: b.batchNo ?? b.batch_no, tankType: b.tankType ?? b.tank_type,
        rows: (b.rows || []).map((r, j) => ({
          id: r.id ?? j, input: r.inputName, origin: r.origin, batchNo: r.batchNo, qty: r.qty, ts: r.timestamp,
        })),
      }))
    } else if (Array.isArray(rec.input_rows)) {
      const byId = new Map()
      rec.input_rows.forEach((r, j) => {
        const k = r.batch_id ?? r.batch_no ?? 'b'
        if (!byId.has(k)) byId.set(k, { id: k, batchNo: r.batch_no, tankType: r.tank_type, rows: [] })
        byId.get(k).rows.push({ id: j, input: r.input_name, origin: r.origin, batchNo: r.batch_no, qty: r.qty_kg, ts: r.timestamp })
      })
      batches = [...byId.values()]
    }
  }

  return (
    <div className="sl-wrapper">
      <div className="sl-title-bar">
        <div className="sl-title-main">
          Batch Operator — Process Job Card Records /{' '}
          <span className="sl-title-hi">प्रोसेस जॉब कार्ड रिकॉर्ड</span>
        </div>
      </div>
      <div className="sl-form">
        <DateBar date={date} onChange={setDate} loading={loading}
          savedAt={rec?.created_at} notFound={!rec && !!date} />

        {rec && (
          <>
            <div className="sl-meta-bar">
              <div className="sl-meta-field">
                <label className="sl-label">Shift / <span className="sl-label-hi">पाली</span></label>
                <input className="sl-input" readOnly value={show(rec.shift)} />
              </div>
              <div className="sl-meta-field">
                <label className="sl-label">Operator Name / <span className="sl-label-hi">ऑपरेटर नाम</span></label>
                <input className="sl-input" readOnly value={show(rec.operator_name || rec.operator)} />
              </div>
            </div>

            <div className="sl-section-title">
              Inputs (kg) / <span className="sl-hi">इनपुट (किग्रा)</span>
            </div>
            <div className="sl-batch-cards-wrap">
              {batches.length === 0 && <div className="sc-no-data">No batches in this record.</div>}
              {batches.map((b, i) => {
                const total = b.rows.reduce((s, r) => s + (parseFloat(r.qty) || 0), 0)
                const open = expanded[b.id] !== false   // open by default
                return (
                  <div key={b.id} className="sl-batch-card sl-batch-card-completed">
                    <div className="sl-batch-card-header sl-batch-card-header-completed">
                      <span className="sl-batch-card-summary">
                        Batch-{i + 1}
                        {has(b.batchNo) ? ` · ${b.batchNo}` : ''}
                        {has(b.tankType) ? ` · ${tank(b.tankType)}` : ''}
                        {` · ${total} kg`}
                        <span className="sl-batch-completed-badge">✓ Completed</span>
                      </span>
                      <div className="sl-batch-card-header-actions">
                        <button type="button" className="sl-batch-toggle-btn"
                          onClick={() => setExpanded(p => ({ ...p, [b.id]: !open }))}>
                          {open ? '▲ Hide / छुपाएं' : '▼ Show / दिखाएं'}
                        </button>
                      </div>
                    </div>
                    {open && (
                      <div className="sl-batch-card-body">
                        <table className="sl-batch-card-table sl-batch-card-table-readonly">
                          <thead>
                            <tr>
                              <th>Input / इनपुट</th>
                              <th>Origin/RM / उद्गम</th>
                              <th>Batch No. / बैच नं.</th>
                              <th>Qty (kg) / मात्रा</th>
                              <th>Timestamp / समय</th>
                            </tr>
                          </thead>
                          <tbody>
                            {b.rows.map(r => (
                              <tr key={r.id}>
                                <td data-label="Input / इनपुट">{show(r.input)}</td>
                                <td data-label="Origin/RM / उद्गम">{show(r.origin)}</td>
                                <td data-label="Batch No. / बैच नं.">{show(r.batchNo)}</td>
                                <td data-label="Qty (kg) / मात्रा">{show(r.qty)}</td>
                                <td data-label="Timestamp / समय">
                                  {has(r.ts) ? <span className="sl-ts-badge">{r.ts}</span> : <span className="sl-ts-empty">—</span>}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        <div className="sl-batch-total-line">
                          Batch Total / <span className="sl-hi">बैच कुल:</span>
                          <strong> {total > 0 ? `${total} kg` : '—'}</strong>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>

            <div className="sl-approval-bar">
              <div className="sl-approval-field">
                <label className="sl-label">Supervisor / <span className="sl-label-hi">सुपरवाइज़र</span></label>
                <input className="sl-input" readOnly value={show(rec.supervisor)} />
              </div>
              <div className="sl-approval-field">
                <label className="sl-label">Manager / <span className="sl-label-hi">मैनेजर</span></label>
                <input className="sl-input" readOnly value={show(rec.manager)} />
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

// ── Batch Traceability ───────────────────────────────────────────────────────
function TraceabilityRecord() {
  const [date, setDate] = useState('')
  const [rec, setRec] = useState(null)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!supabaseReady) return
    latestDate('batch_traceability').then(d => setDate(d || todayISO()))
  }, [])

  useEffect(() => {
    if (!supabaseReady || !date) return
    let cancelled = false
    setLoading(true)
    supabase.from('batch_traceability').select('*').eq('date', date)
      .order('created_at', { ascending: false }).limit(1).maybeSingle()
      .then(({ data }) => {
        if (cancelled) return
        setRec(data || null)
        setLoading(false)
      })
    return () => { cancelled = true }
  }, [date])

  const rows = Array.isArray(rec?.rows) ? rec.rows : []
  const T = v => <td className="bt-td-time">{time12(v)}</td>
  const K = v => <td className="bt-td-sm">{tank(v)}</td>

  return (
    <div className="bt-wrapper">
      <div className="bt-title-bar">
        <div className="bt-title-main">
          Batch Traceability Records / <span className="bt-title-hi">बैच ट्रेसेबिलिटी रिकॉर्ड</span>
        </div>
      </div>
      <div className="bt-form">
        <DateBar date={date} onChange={setDate} loading={loading}
          savedAt={rec?.created_at} notFound={!rec && !!date} />

        {rec && (
          <>
            <div className="bt-table-scroll">
              <table className="bt-table">
                <thead>
                  <tr className="bt-thead-r1">
                    <th className="bt-th-sticky bt-th-batch" rowSpan={2}>Batch No.<br /><span className="bt-hi">बैच नं.</span></th>
                    <th colSpan={3} className="bt-th-group">Batch Charge In<br /><span className="bt-hi">बैच चार्ज इन</span></th>
                    <th colSpan={3} className="bt-th-group">High Speed Mixing<br /><span className="bt-hi">हाई स्पीड मिक्सिंग</span></th>
                    <th colSpan={3} className="bt-th-group">Transfer HS to LS (LST 1/2)<br /><span className="bt-hi">HS से LS ट्रांसफर</span></th>
                    <th colSpan={2} className="bt-th-group">1st Storage<br /><span className="bt-hi">प्रथम स्टोरेज</span></th>
                    <th colSpan={2} className="bt-th-group">2nd Storage<br /><span className="bt-hi">द्वितीय स्टोरेज</span></th>
                    <th colSpan={3} className="bt-th-group">Finish Slurry<br /><span className="bt-hi">फिनिश स्लरी</span></th>
                  </tr>
                  <tr className="bt-thead-r2">
                    {['Tank', 'Start', 'Stop', 'Tank', 'Start', 'Stop', 'Tank', 'Start', 'Stop',
                      'Start', 'Stop', 'Start', 'Stop', 'Tank', 'Start', 'Stop'].map((h, i) => (
                      <th key={i}>{h}<br /><span className="bt-hi">{h === 'Tank' ? 'टैंक' : h === 'Start' ? 'शुरू' : 'बंद'}</span></th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, ri) => (
                    <tr key={r.id ?? ri} className={ri % 2 === 0 ? '' : 'bt-tr-alt'}>
                      <td className="bt-td-sticky bt-td-batch">{show(r.batch_no)}</td>
                      {K(r.charge_tank)}{T(r.charge_start)}{T(r.charge_stop)}
                      {K(r.hs_tank)}{T(r.hs_start)}{T(r.hs_stop)}
                      {K(r.lst_tank)}{T(r.lst_start)}{T(r.lst_stop)}
                      {T(r.s1_start)}{T(r.s1_stop)}
                      {T(r.s2_start)}{T(r.s2_stop)}
                      {K(r.finish_tank)}{T(r.finish_start)}{T(r.finish_stop)}
                    </tr>
                  ))}
                  {rows.length === 0 && (
                    <tr><td colSpan={17} className="sc-no-data">No batch rows in this record.</td></tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="bt-total-section">
              <div className="bt-section-title">
                Total Running Hours / <span style={{ fontWeight: '400', fontSize: '11px' }}>कुल चलने के घंटे</span>
              </div>
              <div className="bt-total-grid">
                {TOTAL_RUNNING_TANKS.map(t => (
                  <div key={t.key} className="bt-total-field">
                    <label className="bt-label">{t.label}</label>
                    <input className="bt-input bt-total-auto" readOnly tabIndex={-1} value={show(rec[t.key])} />
                  </div>
                ))}
              </div>
            </div>

            <div className="bt-sig-bar">
              <div className="bt-sig-field">
                <label className="bt-label">Checked By / <span className="bt-label-hi">जाँच की गई</span></label>
                <input className="bt-input" readOnly value={show(rec.checked_by)} />
              </div>
              <div className="bt-sig-field">
                <label className="bt-label">Approved By / <span className="bt-label-hi">अनुमोदित</span></label>
                <input className="bt-input" readOnly value={show(rec.approved_by)} />
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

// ── Slurry Consumption ───────────────────────────────────────────────────────
function ConsumptionRecord() {
  const [all, setAll] = useState(null)   // [{ row, created_at }]
  const [date, setDate] = useState('')

  useEffect(() => {
    if (!supabaseReady) return
    supabase.from('slurry_consumption').select('rows, created_at').then(({ data }) => {
      const list = (data || []).flatMap(r => (r.rows || [])
        .filter(x => x && x.date).map(x => ({ row: x, created_at: r.created_at })))
      setAll(list)
      const latest = list.map(x => x.row.date).sort().pop()
      setDate(latest || todayISO())
    })
  }, [])

  const hit = (all || [])
    .filter(x => x.row.date === date)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0]
  const r = hit?.row

  const fmtD = v => {
    const n = parseFloat(v)
    if (!has(v) || isNaN(n)) return '—'
    return n > 0 ? `+${n.toFixed(0)}` : n.toFixed(0)
  }
  const cls = v => {
    const n = parseFloat(v)
    return isNaN(n) ? '' : n > 0 ? 'sc-pos' : n < 0 ? 'sc-neg' : ''
  }

  return (
    <div className="sc-wrapper">
      <div className="sc-title-bar">
        <div className="sc-title-main">
          Slurry Consumption Report / <span className="sc-title-hi">स्लरी खपत रिपोर्ट</span>
        </div>
      </div>

      <DateBar date={date} onChange={setDate} loading={all === null}
        savedAt={hit?.created_at} notFound={all !== null && !r && !!date} />

      {r && (
        <div className="sc-table-scroll">
          <table className="sc-table">
            <thead>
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
              </tr>
            </thead>
            <tbody>
              <tr className="sc-past-row">
                <td className="sc-td-sticky sc-td-date sc-past-date">{formatDate(r.date)}</td>
                <td className="sc-past-val">{show(r.opening_bal)}</td>
                <td className="sc-past-val">{show(r.total_batches)}</td>
                <td className="sc-past-val">{show(r.closing_bal)}</td>
                <td className="sc-past-val">{show(r.slurry_consumed)}</td>
                <td className="sc-past-val">{show(r.production)}</td>
                <td className={`sc-calc-cell ${cls(r.diff)}`}><span className="sc-calc-val">{fmtD(r.diff)}</span></td>
                <td className={`sc-calc-cell ${cls(r.cumulative_diff)}`}><span className="sc-calc-val">{fmtD(r.cumulative_diff)}</span></td>
                <td className="sc-past-val">{show(r.prepared_by)}</td>
                <td className="sc-past-val">{show(r.qc_lab)}</td>
                <td className="sc-past-val">{show(r.store_dept)}</td>
                <td className="sc-past-val">{show(r.sanction_by)}</td>
                <td className="sc-past-val">{show(r.approved_by)}</td>
                <td className="sc-past-val">{show(r.timestamp)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

export default function BatchOperatorRecords() {
  const [active, setActive] = useState('process')
  if (!supabaseReady) return <div className="sc-no-data">Supabase is not configured.</div>
  return (
    <div className="sw-wrapper">
      <div className="sw-tab-bar">
        {TABS.map(t => (
          <button key={t.key} type="button"
            className={`sw-tab-btn ${active === t.key ? 'sw-tab-active' : ''}`}
            onClick={() => setActive(t.key)}>
            {t.label}
          </button>
        ))}
      </div>
      <div className="sw-content">
        {active === 'process'      && <JobCardRecord />}
        {active === 'traceability' && <TraceabilityRecord />}
        {active === 'consumption'  && <ConsumptionRecord />}
      </div>
    </div>
  )
}
