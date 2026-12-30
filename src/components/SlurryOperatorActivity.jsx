/**
 * SlurryOperatorActivity — live 36-hour view for Production Activity.
 *
 * Sources (per date):
 *   operator_shared_draft  section='slurry_mills'  → live mill data being typed
 *   operator_shared_draft  section='slurry_motor'  → live motor amp data being typed
 *   slurry_operator_job_cards                      → saved mill / job card
 *   slurry_operator_motor_amp                      → saved motor amp status
 *
 * A date is active when ANY of its parts was saved or last updated within 36 h.
 * Live drafts are only shown when the corresponding saved record does not yet
 * exist for that date (same logic as BatchOperatorActivity).
 */

import React, { useState, useEffect, useRef, useCallback } from 'react'
import { supabase, supabaseReady } from '../supabaseClient'
import { formatDate } from '../utils/formatDate.js'
import './ProductionActivity.css'

const EXPIRY_MS = 36 * 60 * 60 * 1000
const POLL_MS   = 15 * 1000

const ms  = iso => (iso ? new Date(iso).getTime() : 0)
const has = v  => v !== undefined && v !== null && String(v).trim() !== ''
const show = v => (has(v) ? String(v) : '—')

function stamp12hr(d = new Date()) {
  return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true })
}

function formatRemaining(remainingMs) {
  if (remainingMs <= 0) return 'Expired'
  const totalMin = Math.floor(remainingMs / 60000)
  const h = Math.floor(totalMin / 60)
  const m = totalMin % 60
  if (h === 0 && m === 0) return 'Expiring soon'
  if (h === 0) return `${m}m left`
  return `${h}h ${m}m left`
}

function pickNewest(map, entry) {
  if (!entry.date) return
  const cur = map.get(entry.date)
  if (!cur || entry.at >= cur.at) map.set(entry.date, entry)
}

// ── Normalisers ───────────────────────────────────────────────────────────────

function millsFromDraft(date, data, at) {
  return {
    date, at, isDraft: true,
    supervisor: data?.meta?.supervisor || '',
    manager:    data?.meta?.manager    || '',
    mills: Array.isArray(data?.mills) ? data.mills : [],
  }
}

function millsFromSaved(row) {
  return {
    date: row.date, at: ms(row.created_at), isDraft: false,
    shift:         row.shift         || '',
    operator_name: row.operator_name || '',
    supervisor:    row.supervisor    || '',
    manager:       row.manager       || '',
    mills: Array.isArray(row.mills) ? row.mills : [],
  }
}

function motorFromDraft(date, data, at) {
  return {
    date, at, isDraft: true,
    remark: data?.remark || '',
    motors: Array.isArray(data?.motors) ? data.motors : [],
  }
}

function motorFromSaved(row) {
  return {
    date: row.running_date, at: ms(row.created_at), isDraft: false,
    checked_by: row.checked_by || '',
    remark:     row.remark     || '',
    motors: Array.isArray(row.motor_data) ? row.motor_data : [],
  }
}

const millsHasData = e =>
  has(e.supervisor) || has(e.manager) ||
  (e.mills || []).some(m =>
    has(m.current_amp) || has(m.zirconia_beads) || has(m.remarks) ||
    (m.flow_rates || []).some(f => has(f.value))
  )

const motorHasData = e =>
  has(e.remark) || (e.motors || []).some(m => has(m.amp) || has(m.stop))

// A live draft for mills is worth showing only once at least one mill has a flow rate or amp
const millsIsLive = e =>
  (e.mills || []).some(m => has(m.current_amp) || (m.flow_rates || []).some(f => has(f.value)))

// A live motor draft shows as soon as any amp is entered
const motorIsLive = e =>
  (e.motors || []).some(m => has(m.amp))

// ── Presentational pieces ─────────────────────────────────────────────────────

function SectionShell({ title, isDraft, children }) {
  const [open, setOpen] = useState(true)
  return (
    <div className="pa-bo-section">
      <button type="button" className="pa-bo-section-title pa-bo-toggle"
        onClick={() => setOpen(o => !o)} aria-expanded={open}>
        <span className="pa-bo-caret" aria-hidden="true">{open ? '▼' : '▶'}</span>
        <span>{title}</span>
        <span className={`pa-bo-tag ${isDraft ? 'pa-bo-tag-draft' : 'pa-bo-tag-saved'}`}>
          {isDraft ? 'Live / Typing' : 'Saved'}
        </span>
      </button>
      {open && children}
    </div>
  )
}

function MillsView({ e }) {
  const mills = (e.mills || []).filter(m =>
    has(m.current_amp) || has(m.zirconia_beads) || has(m.remarks) ||
    (m.flow_rates || []).some(f => has(f.value))
  )
  return (
    <SectionShell title="Sand Milling Details / सैंड मिलिंग विवरण" isDraft={e.isDraft}>
      <div className="pa-bo-fields">
        {has(e.shift)         && <span><b>Shift:</b> {show(e.shift)}</span>}
        {has(e.operator_name) && <span><b>Operator:</b> {show(e.operator_name)}</span>}
        {has(e.supervisor)    && <span><b>Supervisor:</b> {show(e.supervisor)}</span>}
        {has(e.manager)       && <span><b>Manager:</b> {show(e.manager)}</span>}
      </div>
      {mills.length === 0 && (
        <div className="pa-status" style={{ padding: '8px 12px' }}>No mill data entered yet.</div>
      )}
      {mills.length > 0 && (
        <div className="pa-table-scroll">
          <table className="pa-table pa-bo-table">
            <thead>
              <tr>
                <th>Mill No.<br /><span className="pa-th-hi">मिल नं.</span></th>
                <th>Flow Rate (L/Sec)<br /><span className="pa-th-hi">प्रवाह दर</span></th>
                <th>Current Amp<br /><span className="pa-th-hi">करंट एम्प</span></th>
                <th>Zirconia Beads (kg)<br /><span className="pa-th-hi">बीड्स</span></th>
                <th>Remarks<br /><span className="pa-th-hi">टिप्पणी</span></th>
              </tr>
            </thead>
            <tbody>
              {mills.map((m, i) => {
                const flows = (m.flow_rates || []).filter(f => has(f.value))
                return (
                  <tr key={i}>
                    <td>{show(m.mill)}</td>
                    <td>
                      {flows.length === 0 ? '—' : flows.map((f, j) => (
                        <div key={j} style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                          <span>{f.value}</span>
                          {has(f.timestamp) && (
                            <span style={{ fontSize: '10px', color: '#888' }}>{f.timestamp}</span>
                          )}
                        </div>
                      ))}
                    </td>
                    <td>
                      {show(m.current_amp)}
                      {has(m.current_amp_ts) && (
                        <div style={{ fontSize: '10px', color: '#888' }}>{m.current_amp_ts}</div>
                      )}
                    </td>
                    <td>
                      {show(m.zirconia_beads)}
                      {has(m.zirconia_beads_ts) && (
                        <div style={{ fontSize: '10px', color: '#888' }}>{m.zirconia_beads_ts}</div>
                      )}
                    </td>
                    <td>{show(m.remarks)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </SectionShell>
  )
}

const MOTOR_NAMES = [
  'Vertical Mill 01', 'Vertical Mill 02', 'Vertical Mill 03', 'Vertical Mill 04',
  'Vertical Mill 05', 'Vertical Mill 06', 'Vertical Mill 07', 'Vertical Mill 08',
  'Vertical Mill 09', 'Vertical Mill 10', 'Attrition Mill 01', 'Attrition Mill 02',
]
const MOTOR_HP = [50,50,50,50,50,50,50,50,50,50,75,60]

function MotorView({ e }) {
  const motors = (e.motors || []).filter(m => has(m.amp) || has(m.stop))
  return (
    <SectionShell title="Running Motor Amp Status / रनिंग मोटर एम्प स्थिति" isDraft={e.isDraft}>
      <div className="pa-bo-fields">
        {has(e.checked_by) && <span><b>Checked By:</b> {show(e.checked_by)}</span>}
        {has(e.remark)     && <span><b>Remark:</b> {show(e.remark)}</span>}
      </div>
      {motors.length === 0 && (
        <div className="pa-status" style={{ padding: '8px 12px' }}>No motor readings entered yet.</div>
      )}
      {motors.length > 0 && (
        <div className="pa-table-scroll">
          <table className="pa-table pa-bo-table">
            <thead>
              <tr>
                <th>Sr.<br /><span className="pa-th-hi">क्र.</span></th>
                <th>Motor Name<br /><span className="pa-th-hi">मोटर नाम</span></th>
                <th>HP</th>
                <th>Amp Reading<br /><span className="pa-th-hi">एम्प रीडिंग</span></th>
                <th>Status<br /><span className="pa-th-hi">स्थिति</span></th>
                <th>Timestamp<br /><span className="pa-th-hi">समय</span></th>
              </tr>
            </thead>
            <tbody>
              {(e.motors || []).map((m, mi) => (
                <tr key={mi}>
                  <td>{mi + 1}</td>
                  <td>{MOTOR_NAMES[mi] || `Motor ${mi + 1}`}</td>
                  <td>{MOTOR_HP[mi] || '—'}</td>
                  <td>{show(m.amp)}</td>
                  <td>{show(m.stop)}</td>
                  <td>{show(m.timestamp)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </SectionShell>
  )
}

// ── Main component ────────────────────────────────────────────────────────────

export default function SlurryOperatorActivity() {
  const [days,    setDays]    = useState([])
  const [loading, setLoading] = useState(true)
  const [error,   setError]   = useState('')
  const [, setTick] = useState(0)
  const channelRef = useRef(null)

  const fetchAll = useCallback(async () => {
    if (!supabaseReady || !supabase) {
      setError('Supabase not configured.')
      setLoading(false)
      return
    }

    const cutoffIso = new Date(Date.now() - EXPIRY_MS).toISOString()
    const cutoffMs  = Date.now() - EXPIRY_MS

    // Fetch everything in parallel
    const [draftRes, jcRes, motorRes] = await Promise.all([
      supabase
        .from('operator_shared_draft')
        .select('section, log_date, data, updated_at')
        .in('section', ['slurry_mills', 'slurry_motor'])
        .gt('updated_at', cutoffIso),
      supabase
        .from('slurry_operator_job_cards')
        .select('date, shift, operator_name, mills, supervisor, manager, created_at')
        .gt('created_at', cutoffIso),
      supabase
        .from('slurry_operator_motor_amp')
        .select('running_date, checked_by, remark, motor_data, created_at')
        .gt('created_at', cutoffIso),
    ])

    const failed = [draftRes, jcRes, motorRes].find(r => r.error)
    if (failed) {
      console.warn('[SlurryOperatorActivity] fetch failed:', failed.error.message)
      setError(failed.error.message)
    } else {
      setError('')
    }

    const toDate = v => String(v || '').slice(0, 10)

    // Collect active dates from saved records
    const activeDates = new Set()
    ;(jcRes.data   || []).forEach(r => { if (r.date)         activeDates.add(toDate(r.date)) })
    ;(motorRes.data || []).forEach(r => { if (r.running_date) activeDates.add(toDate(r.running_date)) })

    // Filter out drafts for which the permanent record is already saved
    const draftList = draftRes.data || []
    const staleFlags = await Promise.all(draftList.map(async d => {
      const date = toDate(d.log_date)
      try {
        if (d.section === 'slurry_mills') {
          const res = await supabase.from('slurry_operator_job_cards').select('id').eq('date', date).limit(1)
          return !res.error && Array.isArray(res.data) && res.data.length > 0
        } else {
          const res = await supabase.from('slurry_operator_motor_amp').select('id').eq('running_date', date).limit(1)
          return !res.error && Array.isArray(res.data) && res.data.length > 0
        }
      } catch { return false }
    }))

    const liveDrafts = draftList.filter((d, i) => !staleFlags[i] && d.log_date)
    liveDrafts.forEach(d => activeDates.add(toDate(d.log_date)))

    const dateList = Array.from(activeDates)

    // For every active date load ALL saved records (regardless of age)
    // so they stay on the card for the full 36-hour window
    const mills = new Map()
    const motor = new Map()

    if (dateList.length > 0) {
      const [jcAll, motorAll] = await Promise.all([
        supabase
          .from('slurry_operator_job_cards')
          .select('date, shift, operator_name, mills, supervisor, manager, created_at')
          .in('date', dateList),
        supabase
          .from('slurry_operator_motor_amp')
          .select('running_date, checked_by, remark, motor_data, created_at')
          .in('running_date', dateList),
      ])

      ;(jcAll.data    || []).forEach(r => { const e = millsFromSaved(r);  if (millsHasData(e)) pickNewest(mills, e) })
      ;(motorAll.data || []).forEach(r => { const e = motorFromSaved(r);  if (motorHasData(e)) pickNewest(motor, e) })
    }

    // Apply live drafts only where no saved record exists yet
    liveDrafts.forEach(d => {
      const at   = ms(d.updated_at)
      const date = toDate(d.log_date)
      if (d.section === 'slurry_mills') {
        const e = millsFromDraft(date, d.data, at)
        if (millsHasData(e) && millsIsLive(e) && !mills.has(date)) pickNewest(mills, e)
      } else {
        const e = motorFromDraft(date, d.data, at)
        if (motorHasData(e) && motorIsLive(e) && !motor.has(date)) pickNewest(motor, e)
      }
    })

    // Build one card per date, keep only within 36-hour window
    const list = dateList.map(date => {
      const millsEntry = mills.get(date) || null
      const motorEntry = motor.get(date) || null
      const at = Math.max(millsEntry?.at || 0, motorEntry?.at || 0)
      return { date, millsEntry, motorEntry, at }
    })
      .filter(d => (d.millsEntry || d.motorEntry) && d.at > cutoffMs)
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))

    setDays(list)
    setLoading(false)
  }, [])

  useEffect(() => {
    fetchAll()
    if (!supabaseReady || !supabase) return undefined

    let ch = supabase.channel('production_activity_slurry_op')
    ;['operator_shared_draft', 'slurry_operator_job_cards', 'slurry_operator_motor_amp'].forEach(table => {
      ch = ch.on('postgres_changes', { event: 'UPDATE', schema: 'public', table }, () => fetchAll())
    })
    ch.subscribe()
    channelRef.current = ch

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
        <div className="pa-status">No active Slurry Operator entries in the last 36 hours.</div>
      )}
      {visible.map(d => {
        const remainingMs = EXPIRY_MS - (Date.now() - d.at)
        const live = (d.millsEntry?.isDraft || d.motorEntry?.isDraft)
        return (
          <div key={d.date} className="pa-group pa-group-bo">
            <div className="pa-group-header">
              <span className="pa-group-title">
                Slurry Operator — {formatDate(d.date)}
              </span>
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
            {d.millsEntry && <MillsView e={d.millsEntry} />}
            {d.motorEntry && <MotorView e={d.motorEntry} />}
          </div>
        )
      })}
    </>
  )
}
