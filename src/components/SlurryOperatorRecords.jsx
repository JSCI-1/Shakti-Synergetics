import React, { useState, useEffect } from 'react'
import { supabase, supabaseReady } from '../supabaseClient'
import { formatDate } from '../utils/formatDate.js'
import './SlurryOperator.css'

/**
 * Admin-only, read-only viewer for saved Slurry Operator records.
 * Uses the exact same so-* CSS classes as SlurryOperator.jsx so the
 * layout looks identical to what the operator filled in.
 * Reads: slurry_operator_job_cards, slurry_operator_motor_amp.
 */

function todayISO() {
  return new Date().toISOString().slice(0, 10)
}

function fmtSavedAt(iso) {
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  return d.toLocaleString('en-IN', {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata',
  })
}

function isoToDMY(iso) {
  if (!iso) return ''
  const [y, m, d] = iso.split('-')
  if (!y || !m || !d) return iso
  return `${d}/${m}/${y}`
}

const has  = v => v !== undefined && v !== null && String(v).trim() !== ''
const show = v => (has(v) ? String(v) : '—')

const MOTOR_NAMES = [
  'Vertical Mill 01', 'Vertical Mill 02', 'Vertical Mill 03', 'Vertical Mill 04',
  'Vertical Mill 05', 'Vertical Mill 06', 'Vertical Mill 07', 'Vertical Mill 08',
  'Vertical Mill 09', 'Vertical Mill 10', 'Attrition Mill 01', 'Attrition Mill 02',
]
const MOTOR_HP = [50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 75, 60]

export default function SlurryOperatorRecords() {
  const [filterDate, setFilterDate] = useState(todayISO())
  const [jobCard,    setJobCard]    = useState(null)
  const [motor,      setMotor]      = useState(null)
  const [loading,    setLoading]    = useState(false)
  const [error,      setError]      = useState('')
  const [motorOpen,  setMotorOpen]  = useState(false)

  useEffect(() => {
    if (!supabaseReady || !filterDate) return
    setLoading(true)
    setError('')
    setJobCard(null)
    setMotor(null)

    Promise.all([
      supabase
        .from('slurry_operator_job_cards')
        .select('*')
        .eq('date', filterDate)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      supabase
        .from('slurry_operator_motor_amp')
        .select('*')
        .eq('running_date', filterDate)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]).then(([jcRes, motorRes]) => {
      if (jcRes.error)    setError(jcRes.error.message)
      else if (motorRes.error) setError(motorRes.error.message)
      else {
        setJobCard(jcRes.data   || null)
        setMotor(motorRes.data  || null)
      }
      setLoading(false)
    })
  }, [filterDate])

  return (
    <div className="so-wrapper">

      {/* Title */}
      <div className="so-title-bar">
        <div className="so-title-main">
          Slurry Operator Records / <span className="so-title-hi">स्लरी ऑपरेटर रिकॉर्ड</span>
        </div>
      </div>

      {/* Date filter */}
      <div className="so-meta-bar" style={{ padding: '12px 16px' }}>
        <div className="so-meta-field">
          <label className="so-label">
            Filter by Date / <span className="so-label-hi">तारीख</span>
          </label>
          <input
            type="date"
            className="so-input"
            value={filterDate}
            onChange={e => setFilterDate(e.target.value)}
          />
        </div>
      </div>

      {loading && <div style={{ padding: '16px', color: '#888' }}>Loading…</div>}
      {error   && <div style={{ padding: '16px', color: '#c62828' }}>Error: {error}</div>}

      {!loading && !error && !jobCard && !motor && (
        <div style={{ padding: '16px', color: '#888' }}>
          No records found for {formatDate(filterDate)} / इस तारीख का कोई रिकॉर्ड नहीं मिला।
        </div>
      )}

      {/* ── Job Card ── */}
      {jobCard && (
        <>
          {/* Saved banner */}
          <div className="so-saved-banner" style={{ margin: '8px 16px' }}>
            🔒 Job Card saved on {fmtSavedAt(jobCard.created_at)} — View only / केवल देखने के लिए
          </div>

          {/* Meta bar — same layout as operator form */}
          <div className="so-meta-bar">
            <div className="so-meta-field">
              <label className="so-label">Date / <span className="so-label-hi">तारीख</span></label>
              <input className="so-input" readOnly value={isoToDMY(jobCard.date)} />
            </div>
            <div className="so-meta-field">
              <label className="so-label">Shift / <span className="so-label-hi">पाली</span></label>
              <input className="so-input" readOnly value={show(jobCard.shift)} />
            </div>
            <div className="so-meta-field">
              <label className="so-label">Operator Name / <span className="so-label-hi">ऑपरेटर नाम</span></label>
              <input className="so-input" readOnly value={show(jobCard.operator_name)} style={{ background: '#f5f0ea' }} />
            </div>
          </div>

          {/* Section title */}
          <div className="so-section-title">
            Sand Milling Details / <span className="so-hi">सैंड मिलिंग विवरण</span>
          </div>

          {/* Mill table — identical structure to operator form */}
          <div className="so-mill-scroll">
            <table className="so-mill-table">
              <thead>
                <tr>
                  <th>Mill No.<br /><span className="so-hi">मिल नं.</span></th>
                  <th>
                    Flow Rate (L/Sec)<br /><span className="so-hi">प्रवाह दर</span>
                    <div style={{ fontWeight: 400, fontSize: 10, color: '#999' }}>Multiple readings</div>
                  </th>
                  <th>Current Amp<br /><span className="so-hi">करंट एम्प</span></th>
                  <th>Zirconox/Zircosil Beads (kg)<br /><span className="so-hi">बीड्स (किग्रा)</span></th>
                  <th>Remarks<br /><span className="so-hi">टिप्पणी</span></th>
                </tr>
              </thead>
              <tbody>
                {(Array.isArray(jobCard.mills) ? jobCard.mills : []).map((mill, mi) => (
                  <tr key={mi} className={mi % 2 === 0 ? '' : 'so-tr-alt'}>
                    <td className="so-mill-name">Mill No. {mill.mill}</td>

                    {/* Flow rates — same so-flow-entry layout */}
                    <td className="so-mill-flow-cell">
                      {(mill.flow_rates || []).map((f, fi) => (
                        <div key={fi} className="so-flow-entry">
                          <div className="so-flow-input-wrap">
                            <span className="so-input-num-wide" style={{
                              display: 'inline-block', background: '#f5f0ea',
                              border: '1px solid #d0c8be', borderRadius: '4px',
                              padding: '5px 8px', minWidth: '60px', fontSize: '13px',
                            }}>
                              {has(f.value) ? f.value : '—'}
                            </span>
                            {f.timestamp && (
                              <span className="so-flow-ts-auto">{f.timestamp}</span>
                            )}
                          </div>
                        </div>
                      ))}
                    </td>

                    {/* Current Amp */}
                    <td>
                      <span className="so-input-num-wide" style={{
                        display: 'inline-block', background: '#f5f0ea',
                        border: '1px solid #d0c8be', borderRadius: '4px',
                        padding: '5px 8px', fontSize: '13px',
                      }}>
                        {has(mill.current_amp) ? mill.current_amp : '—'}
                      </span>
                      {mill.current_amp_ts && (
                        <div><span className="so-flow-ts-auto">{mill.current_amp_ts}</span></div>
                      )}
                    </td>

                    {/* Zirconia Beads */}
                    <td>
                      <span className="so-input-num-wide" style={{
                        display: 'inline-block', background: '#f5f0ea',
                        border: '1px solid #d0c8be', borderRadius: '4px',
                        padding: '5px 8px', fontSize: '13px',
                      }}>
                        {has(mill.zirconia_beads) ? mill.zirconia_beads : '—'}
                      </span>
                      {mill.zirconia_beads_ts && (
                        <div><span className="so-flow-ts-auto">{mill.zirconia_beads_ts}</span></div>
                      )}
                    </td>

                    {/* Remarks */}
                    <td>
                      <span className="so-input-wide-text" style={{
                        display: 'inline-block', background: '#f5f0ea',
                        border: '1px solid #d0c8be', borderRadius: '4px',
                        padding: '5px 8px', fontSize: '13px', minWidth: '80px',
                      }}>
                        {has(mill.remarks) ? mill.remarks : '—'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Approval bar */}
          <div className="so-approval-bar">
            <div className="so-approval-field">
              <label className="so-label">Supervisor / <span className="so-label-hi">सुपरवाइज़र</span></label>
              <input className="so-input" readOnly value={show(jobCard.supervisor)} />
            </div>
            <div className="so-approval-field">
              <label className="so-label">Manager / <span className="so-label-hi">मैनेजर</span></label>
              <input className="so-input" readOnly value={show(jobCard.manager)} />
            </div>
          </div>
        </>
      )}

      {/* ── Motor Amp Status — accordion, same as operator form ── */}
      {motor && (
        <div className="so-accordion">
          <button type="button" className="so-accordion-header" onClick={() => setMotorOpen(o => !o)}>
            <span className="so-accordion-title">
              Running Motor Amp Status / <span className="so-hi">रनिंग मोटर एम्प स्थिति</span>
            </span>
            <span className="so-accordion-icon">{motorOpen ? '▲' : '▼'}</span>
          </button>

          {motorOpen && (
            <div className="so-motor-form" style={{ pointerEvents: 'none' }}>

              <div className="so-saved-banner" style={{ margin: '8px 0' }}>
                🔒 Motor Amp Status saved on {fmtSavedAt(motor.created_at)} — View only / केवल देखने के लिए
              </div>

              <div className="so-motor-meta">
                <div className="so-motor-meta-field">
                  <label className="so-label">Running Date / <span className="so-label-hi">चलने की तारीख</span></label>
                  <input className="so-input" readOnly value={isoToDMY(motor.running_date)} />
                </div>
                <div className="so-motor-meta-field">
                  <label className="so-label">Checked By / <span className="so-label-hi">जाँच की गई</span></label>
                  <input className="so-input" readOnly value={show(motor.checked_by)} style={{ background: '#f5f0ea' }} />
                </div>
              </div>

              <div className="so-motor-scroll">
                <table className="so-motor-table">
                  <thead>
                    <tr>
                      <th>Sr.<br /><span className="so-hi">क्र.</span></th>
                      <th>Motor Name<br /><span className="so-hi">मोटर नाम</span></th>
                      <th>HP</th>
                      <th>Amp Reading<br /><span className="so-hi">एम्प रीडिंग</span></th>
                      <th>Status<br /><span className="so-hi">स्थिति</span></th>
                      <th>Timestamp<br /><span className="so-hi">समय</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {(Array.isArray(motor.motor_data) ? motor.motor_data : []).map((m, mi) => {
                      const ts = m.timestamp
                      return (
                        <tr key={mi} className={mi % 2 === 0 ? '' : 'so-motor-alt'}>
                          <td className="so-motor-sr">{mi + 1}</td>
                          <td className="so-motor-name">{MOTOR_NAMES[mi] || `Motor ${mi + 1}`}</td>
                          <td className="so-motor-hp">{MOTOR_HP[mi] || '—'}</td>
                          <td>
                            <span className="so-motor-input" style={{
                              display: 'inline-block', background: '#f5f0ea',
                              border: '1px solid #d0c8be', borderRadius: '4px',
                              padding: '5px 8px', fontSize: '13px', minWidth: '50px',
                            }}>
                              {has(m.amp) ? m.amp : '—'}
                            </span>
                          </td>
                          <td>
                            <span className="so-motor-select" style={{
                              display: 'inline-block', background: '#f5f0ea',
                              border: '1px solid #d0c8be', borderRadius: '4px',
                              padding: '5px 8px', fontSize: '13px', minWidth: '60px',
                            }}>
                              {has(m.stop) ? m.stop : '—'}
                            </span>
                          </td>
                          <td className="so-motor-ts">
                            {ts
                              ? <span className="so-ts-badge">{ts}</span>
                              : <span className="so-ts-empty">—</span>}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>

              {has(motor.remark) && (
                <div className="so-motor-remark">
                  <label className="so-label">Remark / <span className="so-label-hi">टिप्पणी</span></label>
                  <input className="so-input" readOnly value={motor.remark} />
                </div>
              )}

            </div>
          )}
        </div>
      )}

    </div>
  )
}
