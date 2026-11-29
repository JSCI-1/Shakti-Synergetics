import React, { useState, useEffect, useRef, useCallback } from 'react'
import { supabase, supabaseReady } from '../supabaseClient'
import { formatDate } from '../utils/formatDate.js'
import './ProductionActivity.css'

/**
 * Read-only live view of the Batch Operator (Process Job Card, Batch
 * Traceability Records, Slurry Consumption Report) for Production -> Activity.
 *
 * Sources (per date, newest wins):
 *   - operator_shared_draft  : what operators are typing right now (live)
 *   - process_job_cards / batch_traceability / slurry_consumption :
 *     the saved records (the draft row is deleted when a record is saved)
 * An entry stays visible for 36 hours from its last change / save.
 */

const EXPIRY_MS = 36 * 60 * 60 * 1000
const POLL_MS = 15 * 1000     // fallback refresh if Realtime is not enabled

const TANK_LABELS = {
  'Attrition-1st-1.6MT': '1st Attrition Mill — 1.6 MT',
  'Attrition-2nd-1.2MT': '2nd Attrition Mill — 1.2 MT',
  'HST-1st-8MT': 'HST 1st — 8 MT',
  'HST-2nd-6MT': 'HST 2nd — 6 MT',
  'HS-1(6000)': 'HS-1 (6000)',
  'HS-2(4000)': 'HS-2 (4000)',
  'HS-3(6000)': 'HS-3 (6000)',
  'NM(2000)': 'NM (2000)',
  LST1: 'LST 1',
  LST2: 'LST 2',
  'LST1/2': 'LST 1/2',
}

const tank = v => (v ? (TANK_LABELS[v] || v) : '')
const has = v => v !== undefined && v !== null && String(v).trim() !== ''
const show = v => (has(v) ? String(v) : '—')

// "HH:mm" (24h) -> "h:mm AM/PM"; anything else is shown as-is.
function hm12(v) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v || '').trim())
  if (!m) return has(v) ? String(v) : '—'
  const h = parseInt(m[1], 10)
  if (isNaN(h) || h < 0 || h > 23) return String(v)
  return `${h % 12 === 0 ? 12 : h % 12}:${m[2]} ${h >= 12 ? 'PM' : 'AM'}`
}

function stamp12hr(d) {
  return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true })
}

function formatRemaining(ms) {
  if (ms <= 0) return 'Expired'
  const totalMin = Math.floor(ms / 60000)
  const h = Math.floor(totalMin / 60)
  const m = totalMin % 60
  return h > 0 ? `${h}h ${m}m` : `${m}m`
}

const ms = iso => (iso ? new Date(iso).getTime() : 0)

// ─── normalisers: draft blob / saved row -> one display shape per date ───────

function jobCardFromDraft(date, data, at) {
  const batches = Array.isArray(data?.batches) ? data.batches : []
  return {
    date, at, isDraft: true,
    shift: '', operator: '',
    supervisor: data?.meta?.supervisor || '',
    manager: data?.meta?.manager || '',
    batches: batches.map(b => ({
      batchNo: b.batchNo, tank: b.tankType, completed: !!b.completed,
      rows: (b.rows || []).map(r => ({
        input: r.inputName, origin: r.origin, batchNo: r.batchNo, qty: r.qty, ts: r.timestamp,
      })),
    })),
  }
}

function jobCardFromSaved(row) {
  const flat = Array.isArray(row.input_rows) ? row.input_rows : []
  let k = 0
  return {
    date: row.date, at: ms(row.created_at), isDraft: false,
    shift: row.shift || '', operator: row.operator_name || '',
    supervisor: row.supervisor || '', manager: row.manager || '',
    batches: (Array.isArray(row.batches) ? row.batches : []).map(b => ({
      batchNo: b.batchNo, tank: b.tankType, completed: !!b.completed,
      rows: (b.rows || []).map(r => ({
        input: r.inputName, origin: r.origin, batchNo: r.batchNo, qty: r.qty,
        ts: (flat[k++] || {}).timestamp || r.timestamp || '',
      })),
    })),
  }
}

function traceFromDraft(date, data, at) {
  return {
    date, at, isDraft: true,
    rows: Array.isArray(data?.rows) ? data.rows : [],
    totals: [data?.total_hs1, data?.total_hs2, data?.total_hs3, data?.total_nm],
    checkedBy: data?.checked_by || '', approvedBy: data?.approved_by || '',
  }
}

function traceFromSaved(row) {
  return {
    date: row.date, at: ms(row.created_at), isDraft: false,
    rows: Array.isArray(row.rows) ? row.rows : [],
    totals: [row.total_hs1, row.total_hs2, row.total_hs3, row.total_nm],
    checkedBy: row.checked_by || '', approvedBy: row.approved_by || '',
  }
}

function consumptionFromDraft(date, data, at) {
  return { date, at, isDraft: true, values: data || {} }
}

function consumptionFromSaved(date, values, at) {
  return { date, at, isDraft: false, values: values || {} }
}

// Keep the newest entry per date.
function pickNewest(map, entry) {
  if (!entry.date) return
  const cur = map.get(entry.date)
  if (!cur || entry.at >= cur.at) map.set(entry.date, entry)
}

const jobCardHasData = e => (e.batches || []).some(b =>
  has(b.batchNo) || has(b.tank) || (b.rows || []).some(r => has(r.input) || has(r.origin) || has(r.batchNo) || has(r.qty)))

const TRACE_FIELDS = ['batch_no', 'charge_tank', 'charge_start', 'charge_stop', 'hs_tank', 'hs_start', 'hs_stop',
  'lst_tank', 'lst_start', 'lst_stop', 's1_start', 's1_stop', 's2_start', 's2_stop',
  'finish_tank', 'finish_start', 'finish_stop']
const traceRowHasData = r => !!r && TRACE_FIELDS.some(f => has(r[f]))
const traceHasData = e => (e.rows || []).some(traceRowHasData) || has(e.checkedBy) || has(e.approvedBy)

// A LIVE (not yet saved) entry only shows once the operator has entered a batch
// number: for the Process Job Card, the batch's own Batch No. (not the per-row
// "Batch No." column of the input table, tank or quantities); for Batch
// Traceability, a row that has its batch no. Anything else (just testing a time,
// a pre-filled tank, signatures) stays hidden until then.
const jobCardIsLive = e => (e.batches || []).some(b => has(b.batchNo))
const traceIsLive = e => (e.rows || []).some(r => !!r && has(r.batch_no))

const consumptionHasData = e => Object.entries(e.values || {}).some(([k, v]) => k !== 'date' && k !== 'timestamp' && has(v))

// ─── presentational pieces ───────────────────────────────────────────────────

// Collapsible section (▼ open / ▶ closed). Sections start open.
function SectionShell({ title, isDraft, draftLabel, children }) {
  const [open, setOpen] = useState(true)
  return (
    <div className="pa-bo-section">
      <button type="button" className="pa-bo-section-title pa-bo-toggle" onClick={() => setOpen(o => !o)} aria-expanded={open}>
        <span className="pa-bo-caret" aria-hidden="true">{open ? '▼' : '▶'}</span>
        <span>{title}</span>
        <span className={`pa-bo-tag ${isDraft ? 'pa-bo-tag-draft' : 'pa-bo-tag-saved'}`}>
          {isDraft ? (draftLabel || 'Draft / Typing') : 'Saved'}
        </span>
      </button>
      {open && children}
    </div>
  )
}

// One batch card: header always visible, its table opens on click (starts closed).
function BatchCard({ b, rows, total }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="pa-bo-batch">
      <button type="button" className="pa-bo-batch-head pa-bo-toggle" onClick={() => setOpen(o => !o)} aria-expanded={open}>
        <span className="pa-bo-caret" aria-hidden="true">{open ? '▼' : '▶'}</span>
        <span><b>Batch No.:</b> {show(b.batchNo)}</span>
        <span><b>Tank:</b> {show(tank(b.tank))}</span>
        <span><b>Total:</b> {total} kg</span>
        <span className={`pa-bo-tag ${b.completed ? 'pa-bo-tag-saved' : 'pa-bo-tag-draft'}`}>
          {b.completed ? 'Completed' : 'In progress'}
        </span>
      </button>
      {open && (
        <div className="pa-table-scroll">
          <table className="pa-table pa-bo-table">
            <thead>
              <tr>
                <th>Input<br /><span className="pa-th-hi">इनपुट</span></th>
                <th>Origin / RM<br /><span className="pa-th-hi">मूल</span></th>
                <th>Batch No.<br /><span className="pa-th-hi">बैच नं.</span></th>
                <th>Qty (kg)<br /><span className="pa-th-hi">मात्रा</span></th>
                <th>Time<br /><span className="pa-th-hi">समय</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, j) => (
                <tr key={j}>
                  <td>{show(r.input)}</td>
                  <td>{show(r.origin)}</td>
                  <td>{show(r.batchNo)}</td>
                  <td>{show(r.qty)}</td>
                  <td>{show(r.ts)}</td>
                </tr>
              ))}
              <tr className="pa-bo-total-row">
                <td colSpan={3}>Batch Total / बैच कुल</td>
                <td>{total}</td>
                <td />
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
function JobCardView({ e }) {
  const batches = e.batches.filter(b =>
    has(b.batchNo) || has(b.tank) || b.rows.some(r => has(r.input) || has(r.origin) || has(r.batchNo) || has(r.qty)))
  return (
    <SectionShell title="Process Job Card / प्रोसेस जॉब कार्ड" isDraft={e.isDraft} draftLabel="Draft - Save Job Card not clicked yet">
      <div className="pa-bo-fields">
        <span><b>Shift:</b> {show(e.shift)}</span>
        <span><b>Operator:</b> {show(e.operator)}</span>
        <span><b>Supervisor:</b> {show(e.supervisor)}</span>
        <span><b>Manager:</b> {show(e.manager)}</span>
      </div>
      {batches.map((b, i) => {
        const rows = b.rows.filter(r => has(r.input) || has(r.origin) || has(r.batchNo) || has(r.qty))
        const total = rows.reduce((s, r) => s + (parseFloat(r.qty) || 0), 0)
        return <BatchCard key={i} b={b} rows={rows} total={total} />
      })}
    </SectionShell>
  )
}
function TraceView({ e }) {
  const rows = e.rows.filter(traceRowHasData)
  return (
    <SectionShell title="Batch Traceability Records / बैच ट्रेसेबिलिटी" isDraft={e.isDraft}>

      <div className="pa-table-scroll">
        <table className="pa-table pa-bo-table">
          <thead>
            <tr>
              <th rowSpan={2}>Batch No.</th>
              <th colSpan={3} className="pa-th-group">Batch Charge In</th>
              <th colSpan={3} className="pa-th-group">High Speed Mixing</th>
              <th colSpan={3} className="pa-th-group">LST</th>
              <th colSpan={2} className="pa-th-group">Sieve 1</th>
              <th colSpan={2} className="pa-th-group">Sieve 2</th>
              <th colSpan={3} className="pa-th-group">Finish Slurry</th>
            </tr>
            <tr>
              {['Tank', 'Start', 'Stop', 'Tank', 'Start', 'Stop', 'Tank', 'Start', 'Stop', 'Start', 'Stop', 'Start', 'Stop', 'Tank', 'Start', 'Stop']
                .map((h, i) => <th key={i} className="pa-th-sub">{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td>{show(r.batch_no)}</td>
                <td>{show(tank(r.charge_tank))}</td><td>{hm12(r.charge_start)}</td><td>{hm12(r.charge_stop)}</td>
                <td>{show(tank(r.hs_tank))}</td><td>{hm12(r.hs_start)}</td><td>{hm12(r.hs_stop)}</td>
                <td>{show(tank(r.lst_tank))}</td><td>{hm12(r.lst_start)}</td><td>{hm12(r.lst_stop)}</td>
                <td>{hm12(r.s1_start)}</td><td>{hm12(r.s1_stop)}</td>
                <td>{hm12(r.s2_start)}</td><td>{hm12(r.s2_stop)}</td>
                <td>{show(r.finish_tank)}</td><td>{hm12(r.finish_start)}</td><td>{hm12(r.finish_stop)}</td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={17}>No batch rows entered yet.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="pa-bo-fields">
        <span><b>HS-1:</b> {show(e.totals[0])}</span>
        <span><b>HS-2:</b> {show(e.totals[1])}</span>
        <span><b>HS-3:</b> {show(e.totals[2])}</span>
        <span><b>NM:</b> {show(e.totals[3])}</span>
        <span><b>Checked By:</b> {show(e.checkedBy)}</span>
        <span><b>Approved By:</b> {show(e.approvedBy)}</span>
      </div>
    </SectionShell>
  )
}

function ConsumptionView({ e }) {
  const v = e.values || {}
  const cells = [
    ['Opening Bal.', v.opening_bal], ['Total Weight of Batches', v.total_batches],
    ['Closing Bal.', v.closing_bal], ['Slurry Consumed', v.slurry_consumed],
    ['Production', v.production], ['Diff.', v.diff], ['Cumulative Diff.', v.cumulative_diff],
    ['Prepared By', v.prepared_by], ['QC Lab', v.qc_lab], ['Store Dept.', v.store_dept],
    ['Sanction By', v.sanction_by], ['Approved By', v.approved_by], ['Timestamp', v.timestamp],
  ]
  return (
    <SectionShell title="Slurry Consumption Report / स्लरी खपत रिपोर्ट" isDraft={e.isDraft}>

      <div className="pa-table-scroll">
        <table className="pa-table pa-bo-table">
          <thead><tr>{cells.map(([h]) => <th key={h}>{h}</th>)}</tr></thead>
          <tbody><tr>{cells.map(([h, val]) => <td key={h}>{show(val)}</td>)}</tr></tbody>
        </table>
      </div>
    </SectionShell>
  )
}

// ─── main component ──────────────────────────────────────────────────────────

export default function BatchOperatorActivity() {
  const [days, setDays] = useState([])      // [{ date, jobCard, trace, consumption, at }]
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [, setTick] = useState(0)
  const channelRef = useRef(null)

  const fetchAll = useCallback(async () => {
    if (!supabaseReady || !supabase) { setError('Supabase not configured.'); setLoading(false); return }
    const cutoffIso = new Date(Date.now() - EXPIRY_MS).toISOString()
    const cutoffMs = Date.now() - EXPIRY_MS

    const [draftRes, jcRes, trRes, scRes] = await Promise.all([
      supabase.from('operator_shared_draft')
        .select('section, log_date, data, updated_at')
        .in('section', ['batch_job_card', 'batch_traceability', 'slurry_consumption'])
        .gt('updated_at', cutoffIso),
      supabase.from('process_job_cards')
        .select('date, shift, operator_name, batches, input_rows, supervisor, manager, created_at')
        .gt('created_at', cutoffIso),
      supabase.from('batch_traceability')
        .select('date, rows, total_hs1, total_hs2, total_hs3, total_nm, checked_by, approved_by, created_at')
        .gt('created_at', cutoffIso),
      supabase.from('slurry_consumption')
        .select('rows, created_at')
        .gt('created_at', cutoffIso),
    ])

    const failed = [draftRes, jcRes, trRes, scRes].find(r => r.error)
    if (failed) {
      console.warn('[Batch Operator Activity] fetch failed:', failed.error.message)
      setError(failed.error.message)
    } else {
      setError('')
    }

    const toDate = v => String(v || '').slice(0, 10)

    // 1. Which dates are active? A date is active when ANY of its three parts
    //    (Process Job Card, Batch Traceability, Slurry Consumption) was saved in
    //    the last 36 h, or an operator is entering it right now (live draft).
    const activeDates = new Set()
    ;(jcRes.data || []).forEach(r => { if (r.date) activeDates.add(toDate(r.date)) })
    ;(trRes.data || []).forEach(r => { if (r.date) activeDates.add(toDate(r.date)) })
    ;(scRes.data || []).forEach(rec => (Array.isArray(rec.rows) ? rec.rows : [])
      .forEach(x => { if (x && x.date) activeDates.add(toDate(x.date)) }))

    // A date that was saved EVER is locked in the app, so a draft for that
    // part is stale and must not be shown.
    const savedAlready = async d => {
      const date = toDate(d.log_date)
      try {
        let res
        if (d.section === 'batch_job_card') {
          res = await supabase.from('process_job_cards').select('id').eq('date', date).limit(1)
        } else if (d.section === 'batch_traceability') {
          res = await supabase.from('batch_traceability').select('id').eq('date', date).limit(1)
        } else {
          res = await supabase.from('slurry_consumption').select('id').contains('rows', JSON.stringify([{ date }])).limit(1)
        }
        return !res.error && Array.isArray(res.data) && res.data.length > 0
      } catch { return false }
    }
    const draftList = draftRes.data || []
    const staleFlags = await Promise.all(draftList.map(savedAlready))
    const liveDrafts = draftList.filter((d, i) => !staleFlags[i] && d.log_date)
    liveDrafts.forEach(d => activeDates.add(toDate(d.log_date)))

    const dateList = Array.from(activeDates)
    const jc = new Map(), tr = new Map(), sc = new Map()

    // 2. For every active date, load ALL THREE saved parts, whatever their age,
    //    so they stay together on the card for the whole 36-hour window.
    if (dateList.length > 0) {
      const [jcAll, trAll, scAll] = await Promise.all([
        supabase.from('process_job_cards')
          .select('date, shift, operator_name, batches, input_rows, supervisor, manager, created_at')
          .in('date', dateList),
        supabase.from('batch_traceability')
          .select('date, rows, total_hs1, total_hs2, total_hs3, total_nm, checked_by, approved_by, created_at')
          .in('date', dateList),
        Promise.all(dateList.map(date =>
          supabase.from('slurry_consumption').select('rows, created_at').contains('rows', JSON.stringify([{ date }])))),
      ])
      const err2 = [jcAll, trAll, ...scAll].find(r => r.error)
      if (err2) { console.warn('[Batch Operator Activity] fetch failed:', err2.error.message); setError(err2.error.message) }

      ;(jcAll.data || []).forEach(r => { const e = jobCardFromSaved(r); if (jobCardHasData(e)) pickNewest(jc, e) })
      ;(trAll.data || []).forEach(r => { const e = traceFromSaved(r); if (traceHasData(e)) pickNewest(tr, e) })
      scAll.forEach(res => (res.data || []).forEach(rec => {
        (Array.isArray(rec.rows) ? rec.rows : []).forEach(x => {
          if (x && x.date && activeDates.has(toDate(x.date))) {
            const e = consumptionFromSaved(toDate(x.date), x, ms(rec.created_at))
            if (consumptionHasData(e)) pickNewest(sc, e)
          }
        })
      }))
    }

    // 3. Live drafts only for parts that are not saved yet for that date.
    liveDrafts.forEach(d => {
      const at = ms(d.updated_at)
      const date = toDate(d.log_date)
      if (d.section === 'batch_job_card') {
        const e = jobCardFromDraft(date, d.data, at)
        if (jobCardHasData(e) && jobCardIsLive(e) && !jc.has(date)) pickNewest(jc, e)
      } else if (d.section === 'batch_traceability') {
        const e = traceFromDraft(date, d.data, at)
        if (traceHasData(e) && traceIsLive(e) && !tr.has(date)) pickNewest(tr, e)
      } else if (d.section === 'slurry_consumption') {
        const e = consumptionFromDraft(date, d.data, at)
        if (consumptionHasData(e) && !sc.has(date)) pickNewest(sc, e)
      }
    })

    // 4. ONE 36-hour window per date, counted from the LAST save (or last live
    //    entry) of any of the three parts. All three parts show/hide together.
    const list = dateList.map(date => {
      const jobCard = jc.get(date) || null
      const trace = tr.get(date) || null
      const consumption = sc.get(date) || null
      const at = Math.max(jobCard?.at || 0, trace?.at || 0, consumption?.at || 0)
      return { date, jobCard, trace, consumption, at }
    }).filter(d => (d.jobCard || d.trace || d.consumption) && d.at > cutoffMs)
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
    setDays(list)
    setLoading(false)
  }, [])

  useEffect(() => {
    fetchAll()
    if (!supabaseReady || !supabase) return undefined

    let ch = supabase.channel('production_activity_batch_op')
    ;['operator_shared_draft', 'process_job_cards', 'batch_traceability', 'slurry_consumption'].forEach(table => {
      ch = ch.on('postgres_changes', { event: '*', schema: 'public', table }, () => { fetchAll() })
    })
    ch.subscribe()
    channelRef.current = ch

    // Fallback refresh + expiry re-evaluation, even if Realtime is off for these tables.
    const timer = setInterval(() => { setTick(t => t + 1); fetchAll() }, POLL_MS)

    return () => {
      clearInterval(timer)
      if (channelRef.current) supabase.removeChannel(channelRef.current)
      channelRef.current = null
    }
  }, [fetchAll])

  const visible = days.filter(d => Date.now() - d.at < EXPIRY_MS)

  if (loading) return <div className="pa-status">Loading…</div>

  return (
    <>
      {error && <div className="pa-error">Error: {error}</div>}
      {!error && visible.length === 0 && (
        <div className="pa-status">No active Batch Operator entries in the last 36 hours.</div>
      )}
      {visible.map(d => {
        const remainingMs = EXPIRY_MS - (Date.now() - d.at)
        const live = (d.jobCard?.isDraft || d.trace?.isDraft || d.consumption?.isDraft)
        return (
          <div key={d.date} className="pa-group pa-group-bo">
            <div className="pa-group-header">
              <span className="pa-group-title">Batch Operator — {formatDate(d.date)}</span>
              <span className="pa-24h-pill">🕐 Showing lasts upto 36 hours only</span>
            </div>
            <div className="pa-group-meta">
              <span className="pa-meta-item">
                <span className="pa-meta-k">Status</span>
                <span className="pa-meta-v">{live ? 'Live (being entered)' : 'Saved'}</span>
              </span>
              <span className="pa-meta-item">
                <span className="pa-meta-k">Last saved / entered</span>
                <span className="pa-meta-v">{stamp12hr(new Date(d.at))}</span>
              </span>
              <span className="pa-meta-item">
                <span className="pa-meta-k">Remaining</span>
                <span className={`pa-meta-v pa-meta-remaining${remainingMs < 60 * 60 * 1000 ? ' pa-meta-remaining-low' : ''}`}>
                  {formatRemaining(remainingMs)}
                </span>
              </span>
            </div>
            {d.jobCard && <JobCardView e={d.jobCard} />}
            {d.trace && <TraceView e={d.trace} />}
            {d.consumption && <ConsumptionView e={d.consumption} />}
          </div>
        )
      })}
    </>
  )
}
