// ═══════════════════════════════════════════════════════════════════════════
// CoaBatchPicker — look up a batch number and DISAMBIGUATE the match.
// ---------------------------------------------------------------------------
// A bare batch number is NOT unique (same batch recurs on other days/dryers/
// grades — see migrations 036/039). So when more than one authoritative FG
// record matches, this component lists every candidate by its identity fields
// (product / grade / manufacturing date / dryer) and makes the operator pick.
// It NEVER silently selects the first row (task §4).
//
// BATCH BROWSER: a collapsible panel above the search box lets operators find
// batch numbers without typing. Two sections:
//   • Recent (last 7 days) — loaded automatically on mount.
//   • Search by Date — a from/to date picker; operator clicks Show to fetch.
// Clicking "↑ Use" on any row fills the search input AND fires the search
// automatically so the operator goes straight to disambiguation.
// ═══════════════════════════════════════════════════════════════════════════

import { useState, useEffect, useRef } from 'react'
import { searchBatches } from './coaService.js'
import { supabase, supabaseReady } from '../../../supabaseClient.js'

// yyyy-mm-dd  →  "03 Nov 2026"
function fmtDate(iso) {
  if (!iso) return '—'
  const d = new Date(iso + 'T00:00:00')
  if (isNaN(d.getTime())) return iso
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
}

// Today's date as yyyy-mm-dd (IST)
function todayISO() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
}

// 7 days ago as yyyy-mm-dd
function sevenDaysAgoISO() {
  const d = new Date()
  d.setDate(d.getDate() - 7)
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
}

// Fetch FG batches for a date range from quality_control_records.
// Returns [{ batchNo, date, grade, product, dryer }] deduplicated and sorted newest-first.
async function fetchBatchesForRange(from, to) {
  if (!supabaseReady || !supabase) return []
  const { data, error } = await supabase
    .from('quality_control_records')
    .select('values')
    .eq('tab', 'fg')
    .gte('values->>date', from)
    .lte('values->>date', to)
    .order('values->>date', { ascending: false })
    .limit(200)
  if (error || !data) return []
  // Deduplicate by batchNo + date
  const seen = new Set()
  const rows = []
  for (const r of data) {
    const bn = (r.values || {}).batch_no
    const dt = (r.values || {}).date
    const gr = (r.values || {}).grade || 'normal'
    const prd = (r.values || {}).product
    const dry = (r.values || {}).dryer
    if (!bn) continue
    const key = bn + '|' + (dt || '')
    if (seen.has(key)) continue
    seen.add(key)
    rows.push({ batchNo: bn, date: dt || '', grade: gr, product: prd, dryer: dry })
  }
  return rows
}

// A single row in the batch browser list.
function BatchRow({ batchNo, date, grade, onUse }) {
  const [used, setUsed] = useState(false)
  function handleUse() {
    setUsed(true)
    onUse(batchNo)
    setTimeout(() => setUsed(false), 1500)
  }
  return (
    <div className="coa-bb-row">
      <span className="coa-bb-batchno">{batchNo}</span>
      <span className="coa-bb-grade">{grade}</span>
      <span className="coa-bb-date">{fmtDate(date)}</span>
      <button
        type="button"
        className={`coa-btn coa-btn-sm coa-bb-use${used ? ' coa-bb-use-done' : ''}`}
        onClick={handleUse}
      >
        {used ? '✓' : '↑ Use'}
      </button>
    </div>
  )
}

export default function CoaBatchPicker({ onAdd, disabled }) {
  const [batchNo, setBatchNo]         = useState('')
  const [candidates, setCandidates]   = useState(null)
  const [searching, setSearching]     = useState(false)
  const [msg, setMsg]                 = useState('')

  // Browser panel state
  const [browserOpen, setBrowserOpen] = useState(false)
  const [recentRows, setRecentRows]   = useState(null)   // null = not loaded yet
  const [recentLoading, setRecentLoading] = useState(false)
  const [rangeFrom, setRangeFrom]     = useState(sevenDaysAgoISO)
  const [rangeTo, setRangeTo]         = useState(todayISO)
  const [rangeRows, setRangeRows]     = useState(null)
  const [rangeLoading, setRangeLoading] = useState(false)

  const inputRef = useRef(null)

  // Load recent batches the first time the browser is opened
  useEffect(() => {
    if (!browserOpen || recentRows !== null) return
    setRecentLoading(true)
    fetchBatchesForRange(sevenDaysAgoISO(), todayISO())
      .then(rows => setRecentRows(rows))
      .finally(() => setRecentLoading(false))
  }, [browserOpen, recentRows])

  async function doSearch(needle) {
    const q = (needle ?? batchNo).trim()
    setMsg('')
    setCandidates(null)
    if (!q) { setMsg('Enter a batch number to search.'); return }
    setBatchNo(q)
    setSearching(true)
    try {
      const rows = await searchBatches(q)
      setCandidates(rows)
      if (rows.length === 0) setMsg(`No saved QC record found for batch "${q}".`)
    } catch {
      setMsg('Search failed. Check the connection and try again.')
    } finally {
      setSearching(false)
    }
  }

  function handleFormSubmit(e) {
    e?.preventDefault?.()
    doSearch()
  }

  // Called when operator clicks "↑ Use" on a browser row
  function handleUse(bn) {
    setBatchNo(bn)
    setCandidates(null)
    setMsg('')
    doSearch(bn)
    // Scroll the search bar into view
    setTimeout(() => inputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 100)
  }

  async function handleRangeShow() {
    if (!rangeFrom || !rangeTo) return
    setRangeLoading(true)
    setRangeRows(null)
    const rows = await fetchBatchesForRange(rangeFrom, rangeTo)
    setRangeRows(rows)
    setRangeLoading(false)
  }

  function pick(c) {
    onAdd?.(c)
    setMsg(`Added batch ${c.batchNo} (${c.product || '—'} / ${c.grade || '—'} / ${c.logDate || '—'} / ${c.dryer || '—'}).`)
  }

  return (
    <div className="coa-picker">

      {/* ── Batch Browser ─────────────────────────────────────────────── */}
      <div className="coa-bb">
        <button
          type="button"
          className="coa-bb-toggle"
          onClick={() => setBrowserOpen(o => !o)}
        >
          <span className="coa-bb-caret">{browserOpen ? '▼' : '▶'}</span>
          Find a Batch Number
          <span className="coa-bb-hint">{browserOpen ? 'Click to hide' : 'Browse recent or search by date'}</span>
        </button>

        {browserOpen && (
          <div className="coa-bb-panel">

            {/* Recent — last 7 days */}
            <div className="coa-bb-section-title">Recent — last 7 days</div>
            {recentLoading && <div className="coa-bb-empty">Loading…</div>}
            {!recentLoading && recentRows && recentRows.length === 0 && (
              <div className="coa-bb-empty">No FG batches found in the last 7 days.</div>
            )}
            {!recentLoading && recentRows && recentRows.length > 0 && (
              <div className="coa-bb-list">
                {recentRows.map((r, i) => (
                  <BatchRow key={r.batchNo + '|' + r.date + '|' + i} batchNo={r.batchNo} date={r.date} grade={r.grade} onUse={handleUse} />
                ))}
              </div>
            )}

            {/* Search by Date range */}
            <div className="coa-bb-section-title" style={{ marginTop: '14px' }}>Search by Date</div>
            <div className="coa-bb-range-bar">
              <input
                type="date"
                className="coa-input coa-bb-date-input"
                value={rangeFrom}
                onChange={e => setRangeFrom(e.target.value)}
              />
              <span className="coa-bb-range-sep">to</span>
              <input
                type="date"
                className="coa-input coa-bb-date-input"
                value={rangeTo}
                onChange={e => setRangeTo(e.target.value)}
              />
              <button
                type="button"
                className="coa-btn coa-btn-sm"
                onClick={handleRangeShow}
                disabled={rangeLoading || !rangeFrom || !rangeTo}
              >
                {rangeLoading ? 'Loading…' : 'Show'}
              </button>
            </div>

            {rangeRows && rangeRows.length === 0 && (
              <div className="coa-bb-empty">No FG batches found for this date range.</div>
            )}
            {rangeRows && rangeRows.length > 0 && (
              <div className="coa-bb-list">
                {rangeRows.map((r, i) => (
                  <BatchRow key={r.batchNo + '|' + r.date + '|range|' + i} batchNo={r.batchNo} date={r.date} grade={r.grade} onUse={handleUse} />
                ))}
              </div>
            )}

          </div>
        )}
      </div>

      {/* ── Search bar ────────────────────────────────────────────────── */}
      <form className="coa-picker-bar" onSubmit={handleFormSubmit} ref={inputRef}>
        <input
          className="coa-input"
          placeholder="Batch No. (e.g. ND2-260795)"
          value={batchNo}
          onChange={e => setBatchNo(e.target.value)}
          disabled={disabled}
        />
        <button type="submit" className="coa-btn" disabled={disabled || searching}>
          {searching ? 'Searching…' : 'Search'}
        </button>
      </form>

      {msg && <div className="coa-picker-msg">{msg}</div>}

      {candidates && candidates.length > 1 && (
        <div className="coa-disambig">
          <div className="coa-disambig-title">
            {candidates.length} records match this batch number — select the correct one:
          </div>
          <table className="coa-disambig-table">
            <thead>
              <tr><th>Product</th><th>Grade</th><th>Mfg Date</th><th>Dryer</th><th></th></tr>
            </thead>
            <tbody>
              {candidates.map(c => (
                <tr key={c.sourceRecordId}>
                  <td>{c.product || '—'}</td>
                  <td>{c.grade || '—'}</td>
                  <td>{c.logDate || '—'}</td>
                  <td>{c.dryer || '—'}</td>
                  <td><button type="button" className="coa-btn coa-btn-sm" onClick={() => pick(c)} disabled={disabled}>Add</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {candidates && candidates.length === 1 && (
        <div className="coa-disambig">
          <div className="coa-disambig-one">
            Found: <b>{candidates[0].product || '—'}</b> / {candidates[0].grade || '—'} / {candidates[0].logDate || '—'} / Dryer {candidates[0].dryer || '—'}
          </div>
          <button type="button" className="coa-btn" onClick={() => pick(candidates[0])} disabled={disabled}>
            Add this batch
          </button>
        </div>
      )}
    </div>
  )
}
