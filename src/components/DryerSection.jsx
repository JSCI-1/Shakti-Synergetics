import React, { useState, useEffect, useRef, useCallback } from 'react'
import { supabase, supabaseReady } from '../supabaseClient'
import { useDraft, useUserId } from '../utils/useDraft.js'
import { computeDryerTotals } from '../utils/dryerTotals.js'
import { Bags25TotalCell, Bags5010TotalCell, KgTotalCell, TotalsLeadCell } from './DryerTotalCell.jsx'
import {
  computeRowDiff,
  seedLegacyHistory,
  applyEdit,
  mergeHistoryByTs,
  buildEventsTrail,
  latestFieldEditIso,
  fmtIstTs,
  HISTORY_SCALAR_FIELDS,
} from './dryerHistory.js'
import './DryerSection.css'



const TIME_SLOTS = [
  '08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00',
  '16:00', '17:00', '18:00', '19:00', '20:00', '21:00', '22:00', '23:00',
  '00:00', '01:00', '02:00', '03:00', '04:00', '05:00', '06:00', '07:00',
]

// Hours that belong to the DAY shift (08:00–19:00). Every other TIME_SLOT
// (20:00–23:00 and 00:00–07:00) belongs to the NIGHT shift. Used to auto-pick a
// shift per hour when the operator did not select one manually.
const DAY_SHIFT_HOURS = new Set([
  '08:00', '09:00', '10:00', '11:00', '12:00', '13:00',
  '14:00', '15:00', '16:00', '17:00', '18:00', '19:00',
])

// Resolve the shift a given hour is SAVED under. The hour ALWAYS decides:
//   • 08:00–19:00 → 'Day'
//   • 20:00–07:00 → 'Night'
// This holds even if the operator picked the other shift in the dropdown — e.g.
// an hour of 20:00 is ALWAYS saved as Night even when 'Day' is selected. The
// dropdown no longer controls a row's stored shift; the row's own time does.
function shiftForHour(hour) {
  return DAY_SHIFT_HOURS.has(hour) ? 'Day' : 'Night'
}


// ── Kg./Hour Production — calculated, not typed ─────────────────────────────
// Kg./Hour = [No. of Bag Per Hours(25) × Bag Size By Wt.(25)]
//          + [No. of Bag Per Hours(50/1000) × Bag Size By Wt(50/1000)]
// A blank input counts as 0; if all four inputs are blank the result is blank.
const KG_INPUT_FIELDS = ['bags_per_hr', 'bag_size_wt', 'bags_per_hr_50', 'bag_size_wt_50']

function computeKgPerHr(row) {
  const blank = KG_INPUT_FIELDS.every(f => String(row[f] ?? '').trim() === '')
  if (blank) return ''
  const n = f => {
    const v = parseFloat(row[f])
    return isNaN(v) ? 0 : v
  }
  const kg = n('bags_per_hr') * n('bag_size_wt') + n('bags_per_hr_50') * n('bag_size_wt_50')
  // Round to 3 decimals and drop trailing zeros (e.g. 1250, 37.5, 0.125)
  return String(Math.round(kg * 1000) / 1000)
}


function stamp12hr() {
  // Include SECONDS so rows saved together in one sitting (e.g. backfilling
  // hours 03:00–07:00 at 07:02) are visually distinct (07:02:30, 07:02:31, …)
  // instead of all reading "07:02 am".
  return new Date().toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  })
}


function emptyRow() {
  return {
    temp_inlet: '',
    temp_outlet: '',
    temp_actual: '',
    temp_fbd1: '',
    temp_fbd2: '',
    temp_chamber: '',

    atomizer_freq: '',
    feed_fc: '',
    c_pressure: '',    // C.Pressure — between Feed F.C. and Feed Pressure
    pressure: '',
    pt_temp: '',

    batch_no: '',
    bags_per_hr: '',
    bag_size_wt: '',
    bags_per_hr_50: '',   // No. of Bag Per Hours(50)
    bag_size_wt_50: '',   // Bag Size By Wt.(50)
    kg_per_hr: '',

    colour: '',
    id_frequency: '',
    remarks: '',

    // Name of the logged-in operator who pressed Save for THIS hour. Captured
    // in saveRow() from the signed-in user; shown after Remarks, before Timestamp.
    operator_name: '',

    // Maintenance — two INDEPENDENT options, each selectable on its own, each
    // recording its OWN timestamp when selected. Shown after Operator Name.
    //   { shifter_screen: '<ISO>'|'' , atomizer_water: '<ISO>'|'' }
    // A non-empty ISO = that option is selected (with that selection time).
    maintenance: { shifter_screen: '', atomizer_water: '' },

    timestamp: '',
    saved: false,
    // Per-field entry/change times for THIS hour's fields { fieldKey: ISO }.
    __ts: {},
  }
}

// Maintenance options (label + the row.maintenance key that stores its ISO time).
const MAINTENANCE_OPTIONS = [
  { key: 'shifter_screen', label: 'Shifter-Screen Cleaning' },
  { key: 'atomizer_water', label: 'Running the Atomizer on Water' },
]

// Production breakdown parts. For each part the operator enters
// "No. of Bags" (<key>_bags) and "Quantity" per bag in kg (<key>_qty); the
// part's Total (kg) is bags × quantity and is stored under <key> itself
// (fine_powder / crust_papadi / startup / packed_production), so everything
// downstream that reads those four totals keeps working.
//
// Startup and Packed Production are split by bag size and AUTO-FILLED from the
// hourly log (see computeAutoProduction): hours whose Batch No. contains
// "startup" go to the Startup rows, all other hours to Packed Production.
// No. of Bags is auto (read-only); Quantity is auto but the operator may change
// it. The combined 'startup' / 'packed_production' totals (and their _bags)
// are still kept up to date, so Total Production of the Day is unchanged.
const PROD_PARTS = [
  { key: 'fine_powder',          label: 'Fine Powder' },
  { key: 'crust_papadi',         label: 'Crust (Papadi)' },
  { key: 'startup_25',           label: 'Startup – 25 kg',                auto: true },
  { key: 'startup_50',           label: 'Startup – 50/1000 kg',           auto: true },
  { key: 'packed_production_25', label: 'Packed Production – 25 kg',      auto: true },
  { key: 'packed_production_50', label: 'Packed Production – 50/1000 kg', auto: true },
]
const AUTO_PROD_KEYS = PROD_PARTS.filter(p => p.auto).map(p => p.key)

// "startup" anywhere in Batch No., any case; "start up" / "start-up" also count.
const STARTUP_RE = /start[\s-]*up/i
function isStartupHour(row) {
  return STARTUP_RE.test(String((row && row.batch_no) || ''))
}

// Most frequent bag size among the hours that have bags ('' when none).
function mostCommonSize(sizes) {
  const counts = {}
  sizes.forEach(s => { counts[s] = (counts[s] || 0) + 1 })
  let best = '', bestN = 0
  Object.keys(counts).forEach(s => { if (counts[s] > bestN) { best = s; bestN = counts[s] } })
  return best
}

// From the 24 hourly rows: for each auto part, the bag count (sum) and the
// bag size (most common size entered in those hours). `mixed` = more than one
// size was used (e.g. 50 and 1000 in the same day) — the operator should check
// the Quantity.
function computeAutoProduction(rows) {
  const acc = {}
  AUTO_PROD_KEYS.forEach(k => { acc[k] = { sum: 0, any: false, sizes: [] } })
  ;(rows || []).forEach(r => {
    if (!r) return
    const group = isStartupHour(r) ? 'startup' : 'packed_production'
    ;[['25', 'bags_per_hr', 'bag_size_wt'], ['50', 'bags_per_hr_50', 'bag_size_wt_50']].forEach(([size, bagsF, sizeF]) => {
      const b = parseFloat(r[bagsF])
      if (!Number.isFinite(b)) return
      const a = acc[`${group}_${size}`]
      a.sum += b
      a.any = true
      const s = parseFloat(r[sizeF])
      if (Number.isFinite(s) && s > 0) a.sizes.push(String(s))
    })
  })
  const out = {}
  AUTO_PROD_KEYS.forEach(k => {
    const a = acc[k]
    let size = mostCommonSize(a.sizes)
    if (!size && a.any && k.endsWith('_25')) size = '25'
    out[k] = {
      bags: a.any ? String(Math.round(a.sum * 1000) / 1000) : '',
      size,
      mixed: new Set(a.sizes).size > 1,
    }
  })
  return out
}

// Sum of two part values as a string ('' when both are blank).
function sumParts(a, b) {
  const x = parseFloat(a), y = parseFloat(b)
  if (!Number.isFinite(x) && !Number.isFinite(y)) return ''
  return String(+((Number.isFinite(x) ? x : 0) + (Number.isFinite(y) ? y : 0)).toFixed(2))
}

// bags × quantity as a string for the form ('' unless BOTH are numbers).
function computeProdPart(bags, qty) {
  const b = parseFloat(bags)
  const q = parseFloat(qty)
  if (!Number.isFinite(b) || !Number.isFinite(q)) return ''
  return String(+(b * q).toFixed(2))
}

// Total Production of the Day (kg) = fine powder + crust(papadi) + startup +
// packed production. Returns a number (sum of the parsed parts; blanks = 0).
function computeTotalProduction(form) {
  var sum = 0
  var any = false

  // Helper to parse a value safely
  var parseNum = function (v) {
    if (v === null || v === undefined || v === '') return NaN
    var n = parseFloat(v)
    return isNaN(n) ? NaN : n
  }

  // Always add fine_powder and crust_papadi (non-split parts)
  var finePowder = parseNum(form.fine_powder)
  if (Number.isFinite(finePowder)) { sum += finePowder; any = true }

  var crustPapadi = parseNum(form.crust_papadi)
  if (Number.isFinite(crustPapadi)) { sum += crustPapadi; any = true }

  // NEW LOGIC: Check if split rows exist and have values
  // Split Startup rows
  var startupSplit25 = parseNum(form.startup_25)
  var startupSplit50 = parseNum(form.startup_50)
  var hasStartupSplit = Number.isFinite(startupSplit25) || Number.isFinite(startupSplit50)

  // Split Packed Production rows
  var packedSplit25 = parseNum(form.packed_production_25)
  var packedSplit50 = parseNum(form.packed_production_50)
  var hasPackedSplit = Number.isFinite(packedSplit25) || Number.isFinite(packedSplit50)

  // Legacy combined fields
  var startupLegacy = parseNum(form.startup)
  var packedLegacy = parseNum(form.packed_production)

  // PRIORITY: Use split rows if they have any data
  // If split rows exist, sum them (ignore legacy combined fields to avoid double-counting)
  if (hasStartupSplit) {
    if (Number.isFinite(startupSplit25)) { sum += startupSplit25; any = true }
    if (Number.isFinite(startupSplit50)) { sum += startupSplit50; any = true }
  } else if (Number.isFinite(startupLegacy)) {
    // Fallback: use legacy startup only if no split data exists
    sum += startupLegacy; any = true
  }

  if (hasPackedSplit) {
    if (Number.isFinite(packedSplit25)) { sum += packedSplit25; any = true }
    if (Number.isFinite(packedSplit50)) { sum += packedSplit50; any = true }
  } else if (Number.isFinite(packedLegacy)) {
    // Fallback: use legacy packed_production only if no split data exists
    sum += packedLegacy; any = true
  }

  return any ? +sum.toFixed(2) : null
}

// Convert a form value to a number for a NUMERIC database column, or null when
// blank. Postgres rejects an empty string ("") for a numeric column with
// "invalid input syntax for type numeric: \"\"", so every numeric field that an
// operator may leave empty MUST be sent as null (or a real number) — never "".
function numOrNull(v) {
  if (v === null || v === undefined) return null
  const s = String(v).trim()
  if (s === '') return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}


/* Calibration sensors */
const CAL_SENSORS = [
  {
    key: 'inlet',
    label: 'Inlet',
    labelHi: 'इनलेट',
  },
  {
    key: 'outlet',
    label: 'Outlet',
    labelHi: 'आउटलेट',
  },
  {
    key: 'ifbd',
    label: 'IFBD',
    labelHi: 'आईएफबीडी',
  },
  {
    key: 'fbd',
    label: 'FBD',
    labelHi: 'एफबीडी',
  },
  {
    key: 'chamber',
    label: 'Chamber',
    labelHi: 'चैम्बर',
  },
]


function emptyForm(dryerType) {
  return {
    dryer_type: dryerType,

    date: '',
    shift: '',

    id_blower_dp: '',
    id_blower_mr: '',

    fd_blower_dp: '',
    fd_blower_mr: '',

    ifbd_dp: '',
    ifbd_mr: '',

    fbd_pct_dp: '',
    fbd_pct_mr: '',

    batch_no: '',
    calibration_due: '',

    cal_inlet_temp: '',
    cal_inlet_sensor: '',

    cal_outlet_temp: '',
    cal_outlet_sensor: '',

    cal_ifbd_temp: '',
    cal_ifbd_sensor: '',

    cal_fbd_temp: '',
    cal_fbd_sensor: '',

    cal_chamber_temp: '',
    cal_chamber_sensor: '',

    // Production breakdown — per part: No. of Bags × Quantity (kg/bag) = Total.
    // The four totals below are DERIVED (bags × qty); Total Production of the
    // Day is their computed sum.
    fine_powder_bags: '',       fine_powder_qty: '',
    crust_papadi_bags: '',      crust_papadi_qty: '',
    startup_bags: '',           startup_qty: '',
    packed_production_bags: '', packed_production_qty: '',
    // Split by bag size, auto-filled from the hourly log (bags read-only,
    // quantity editable; <key>_qty_manual = the operator changed the quantity).
    startup_25_bags: '',           startup_25_qty: '',           startup_25: '',           startup_25_qty_manual: false,
    startup_50_bags: '',           startup_50_qty: '',           startup_50: '',           startup_50_qty_manual: false,
    packed_production_25_bags: '', packed_production_25_qty: '', packed_production_25: '', packed_production_25_qty_manual: false,
    packed_production_50_bags: '', packed_production_50_qty: '', packed_production_50: '', packed_production_50_qty_manual: false,
    fine_powder: '',
    crust_papadi: '',
    startup: '',
    packed_production: '',

    total_production: '',   // now DERIVED = fine_powder + crust_papadi + startup + packed_production
    incharge: '',
    operator: '',

    rows: TIME_SLOTS.map(() => emptyRow()),

    // Per-field entry/change times for the bottom-form + calibration fields
    // { key: ISO }. Calibration cells use keys 'cal_<sensor>_temp' /
    // 'cal_<sensor>_sensor' (same keys as the form fields).
    __ts: {},
  }
}

/**
 * normalizeForm — guarantee a form object has a valid, complete shape.
 *
 * A draft restored from localStorage can be stale or partial (an older build,
 * a quota-truncated write, or a hand-edited value): its `rows` array may be
 * shorter than 24, or a row may be missing fields like `maintenance`,
 * `timestamp`, or `saved`. The hourly render indexes form.rows[i] for every
 * one of the 24 TIME_SLOTS and reads .saved/.colour/.timestamp, so a missing
 * or malformed row throws "cannot read property of undefined" and the whole
 * Dryer section crashes (the "could not load" screen).
 *
 * This merges whatever was restored onto a fresh emptyForm skeleton so EVERY
 * field exists and `rows` is ALWAYS exactly 24 well-formed rows. Existing
 * entered values are preserved; only missing/invalid structure is filled.
 */
function normalizeForm(raw, dryerType) {
  const base = emptyForm(dryerType)
  if (!raw || typeof raw !== 'object') return base

  const merged = { ...base, ...raw, dryer_type: raw.dryer_type || dryerType }

  // __ts must be a plain object.
  merged.__ts = (raw.__ts && typeof raw.__ts === 'object' && !Array.isArray(raw.__ts))
    ? raw.__ts
    : {}

  // rows must be exactly 24 well-formed rows, one per TIME_SLOT.
  const rawRows = Array.isArray(raw.rows) ? raw.rows : []
  merged.rows = TIME_SLOTS.map((_, i) => {
    const r = rawRows[i]
    const row = (r && typeof r === 'object' && !Array.isArray(r))
      ? { ...emptyRow(), ...r }
      : emptyRow()
    // maintenance must be an object with both option keys.
    row.maintenance = (row.maintenance && typeof row.maintenance === 'object' && !Array.isArray(row.maintenance))
      ? { shifter_screen: '', atomizer_water: '', ...row.maintenance }
      : { shifter_screen: '', atomizer_water: '' }
    // __ts per row must be a plain object.
    row.__ts = (row.__ts && typeof row.__ts === 'object' && !Array.isArray(row.__ts))
      ? row.__ts
      : {}
    // Edit-history structures (FEAT-001): preserve existing values, default to
    // {} / [] when absent/malformed. A missing structure means "original save
    // only" (design §8, §9a). NEVER strip these — they ride inside `values` and
    // the per-hour Save path relies on them surviving the destructure.
    row.__hist = (row.__hist && typeof row.__hist === 'object' && !Array.isArray(row.__hist))
      ? row.__hist
      : {}
    row.__events = Array.isArray(row.__events) ? row.__events : []
    return row
  })

  return merged
}


const BLOWERS = [
  {
    label: 'ID Blower',
    labelHi: 'आईडी ब्लोअर',
    dp: 'id_blower_dp',
    mr: 'id_blower_mr',
  },
  {
    label: 'FD Blower',
    labelHi: 'एफडी ब्लोअर',
    dp: 'fd_blower_dp',
    mr: 'fd_blower_mr',
  },
  {
    label: 'IFBD',
    labelHi: 'आईएफबीडी',
    dp: 'ifbd_dp',
    mr: 'ifbd_mr',
  },
  {
    label: 'FBD %',
    labelHi: 'एफबीडी %',
    dp: 'fbd_pct_dp',
    mr: 'fbd_pct_mr',
  },
]


function DryerForm({
  dryerType,
  label,
  labelHi,
  form,
  setForm,
  onClearDraft,
  onBack,
  userName,
  isDryerOperator,
}) {
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')

  // null = not checked yet, false = no log exists, object = already saved
  // { operator, created_at }. Checked every time form.date changes.
  const [logAlreadySaved, setLogAlreadySaved] = useState(null)

  // Repacking Details state — array of repacking entries
  // Each entry: { old_material, old_bags, old_qty, old_total, old_total_manual, new_material, new_bags, new_qty, new_total, new_total_manual }
  const [repackingDetails, setRepackingDetails] = useState([])

  // Repair a stale/partial restored draft ONCE on mount so the section can
  // never crash on a malformed shape (missing rows, missing nested fields).
  // normalizeForm is idempotent, so if the draft is already valid this writes
  // back an equivalent object (the one-time guard still prevents a loop).
  const normalizedRef = useRef(false)
  useEffect(() => {
    if (normalizedRef.current) return
    normalizedRef.current = true
    setForm(p => normalizeForm(p, dryerType))
  }, [])  // eslint-disable-line react-hooks/exhaustive-deps

  // Safe snapshot for THIS render. Even before the normalization effect above
  // commits, reads below go through this guaranteed-complete 24-row shape, so
  // the very first render of a malformed draft cannot throw either.
  const safeForm = normalizeForm(form, dryerType)

  // Total of Kg./Hour Production over all 24 hours ('' when no hour has a value)
  const kgTotal = (() => {
    let sum = 0, any = false
    safeForm.rows.forEach(r => {
      const v = parseFloat(r.kg_per_hr)
      if (!isNaN(v)) { sum += v; any = true }
    })
    return any ? String(Math.round(sum * 1000) / 1000) : ''
  })()

  // Bag-count totals over all 24 hours (No. of Bag Per Hours(25), and
  // (50/1000) in total + split by the 50 / 1000 bag size).
  const bagTotals = computeDryerTotals(safeForm.rows)

  // ── Check whether this (dryer_type, date) already has a saved log sheet ──
  // Runs every time the date changes. When a record already exists we store its
  // operator + saved_at so the UI can show a locked banner and disable the
  // Save Log Sheet button — preventing a second operator from overwriting it.
  useEffect(() => {
    setLogAlreadySaved(null)   // reset to "checking" while date changes
    if (!supabaseReady || !supabase || !form.date) return
    let cancelled = false
    ;(async () => {
      try {
        const { data } = await supabase
          .from('dryer_logs')
          .select('id, operator, created_at')
          .eq('dryer_type', dryerType)
          .eq('date', form.date)
          .order('created_at', { ascending: true })
          .limit(1)
          .maybeSingle()
        if (cancelled) return
        setLogAlreadySaved(data ? { operator: data.operator, created_at: data.created_at } : false)
      } catch {
        if (!cancelled) setLogAlreadySaved(false)
      }
    })()
    return () => { cancelled = true }
  }, [dryerType, form.date])  // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the Operator field = the logged-in person's name when a Dryer Operator
  // is signed in. The footer shows this read-only, and we also force
  // form.operator to the logged-in name so the SAVED log sheet always carries
  // the correct operator (even if an older draft had a different/blank value).
  // An admin (or any other role) viewing the dryer section is NOT affected —
  // they keep the editable box and fill it manually.
  useEffect(() => {
    if (!isDryerOperator || !userName) return
    setForm(p => (p.operator === userName ? p : { ...p, operator: userName }))
  }, [isDryerOperator, userName])  // eslint-disable-line react-hooks/exhaustive-deps

  // Per-row shared-save state (SEPARATE from the form-level `error`
  // used by Save Log Sheet, to avoid collision):
  //   rowSaving[i] — the per-hour upsert for row i is in flight
  //   rowErrors[i] — the last shared-save error message for row i
  const [rowSaving, setRowSaving] = useState({})
  const [rowErrors, setRowErrors] = useState({})

  // The hour the operator most recently interacted with (typed into / toggled).
  // The read-only Shift box reflects THIS hour's shift (Day for 08:00–19:00,
  // Night for 20:00–07:00) so it auto-shows the right shift as they fill rows.
  const [lastActiveHour, setLastActiveHour] = useState('')

  // Per-row EDIT state (FEAT-001, design §8):
  //   rowEditing[i]  — row i is in edit mode (Save Changes / Cancel shown)
  //   rowSnapshot[i] — pre-edit local snapshot of the row, for Cancel (A4)
  const [rowEditing, setRowEditing] = useState({})
  const rowSnapshotRef = useRef({})
  // Fields the operator ACTIVELY TOUCHED during the current edit session, keyed
  // by row index → Set(fieldKey). "Touched" = any keystroke/toggle on the field
  // while in edit mode, EVEN IF the value ends up identical (e.g. clear + retype
  // the same number). On Save Changes we stamp a fresh edit timestamp + history
  // entry for every touched field (Option 2), unioned with the real value diff.
  // Reset when edit mode is entered/left so a later session starts clean.
  const rowTouchedRef = useRef({})

  // ── Rolling-average range validation ─────────────────────────────────────
  // Fields subject to ± 5 range check (matches the 11 columns the user named).
  const RANGE_FIELDS = new Set([
    'temp_inlet', 'temp_outlet', 'temp_actual',
    'temp_fbd1', 'temp_fbd2', 'temp_chamber',
    'atomizer_freq', 'feed_fc', 'c_pressure', 'pt_temp', 'id_frequency',
  ])

  // Yesterday's 24 rows, keyed by hour string (e.g. '08:00'). Loaded once when
  // the date or dryerType changes. Stored in a ref — no re-render needed.
  const yesterdayRowsRef = useRef({})   // { '08:00': { temp_inlet: '180', ... }, … }

  // Per-cell warning state: rowWarnings[rowIndex][fieldKey] = 'high'|'low'|null
  const [rowWarnings, setRowWarnings] = useState({})

  // Rows where the operator clicked "Proceed Anyway" — out-of-range values
  // acknowledged, all other cells unblocked for that row.
  const [rowProceeded, setRowProceeded] = useState({})

  // Tracks which proceeded cell's tooltip is showing on mobile: { 'ri_field': true }
  const [proceededTooltip, setProceededTooltip] = useState({})

  // Mobile: clicking anywhere outside closes any open proceeded tooltip
  useEffect(() => {
    if (Object.keys(proceededTooltip).length === 0) return
    const dismiss = () => setProceededTooltip({})
    document.addEventListener('click', dismiss)
    return () => document.removeEventListener('click', dismiss)
  }, [proceededTooltip])

  // Compute the rolling average for `field` at row `rowIndex`.
  // Combines yesterdayRowsRef (all 24 slots) + today's form rows already filled,
  // finds the 4 rows immediately before the current one in the combined timeline,
  // and returns { avg, min, max } or null when < 4 filled values exist.
  const getRollingRange = useCallback((rowIndex, field, todayRows) => {
    // Build combined timeline: [yesterday slot 0..23, today slot 0..23]
    // TIME_SLOTS order: 08,09,…,23,00,01,…,07  (index 0 = 08:00)
    const combined = TIME_SLOTS.map(h => {
      const v = yesterdayRowsRef.current[h]
      return v ? (v[field] ?? '') : ''
    }).concat(
      todayRows.map(r => r ? (r[field] ?? '') : '')
    )

    // Position of the current row in the combined array = 24 + rowIndex
    const pos = 24 + rowIndex

    // Collect up to 4 numeric values from the 4 positions immediately before pos
    const vals = []
    for (let p = pos - 1; p >= 0 && vals.length < 4; p--) {
      const raw = combined[p]
      const n = parseFloat(raw)
      if (!isNaN(n)) vals.push(n)
    }
    if (vals.length < 4) return null   // not enough history → no check

    const avg = vals.reduce((s, v) => s + v, 0) / vals.length
    return { avg, min: avg - 5, max: avg + 5 }
  }, [])  // eslint-disable-line react-hooks/exhaustive-deps

  // Transient success toast ("… saved successfully"). Positioned bottom-center
  // on mobile and bottom-right on larger screens (see .dr-toast in the CSS),
  // and auto-dismisses 3s after it is shown.
  const [toast, setToast] = useState('')
  const toastTimerRef = useRef(null)
  function showToast(message) {
    setToast(message)
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => setToast(''), 3000)
  }
  // Clear the pending timer if the component unmounts mid-toast.
  useEffect(() => () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
  }, [])

  // Guards the once-per-(dryer,date) cross-device load so it does not
  // thrash against useDraft's 600ms debounced localStorage writer.
  const loadedKeyRef = useRef(null)

  // Tracks the date the hourly rows currently belong to, so that CHANGING the
  // date clears the previous date's rows before loading the new date's shared
  // data. Without this, switching e.g. 26 → 27 left 26's hourly rows (notably
  // the 00:00–07:00 night tail that 27 has not filled yet) lingering in the
  // form — the "yesterday's night data shows under today" bug. Initialized to
  // the restored draft's date so a same-date reload is NOT treated as a change
  // (an in-progress draft for that date is preserved).
  const rowsDateRef = useRef(form.date || '')


  // Record the genuine per-field entry/change time (ISO) the FIRST time a field
  // becomes non-empty and again whenever its value genuinely changes — never the
  // sheet upload time. These maps are sent on save so the Google Sheet shows
  // each field's own Timestamp and preserves unchanged fields' original times.
  //   form.__ts          → bottom-form + calibration field times { key: ISO }
  //   row.__ts (per row) → hourly field times for that hour        { key: ISO }
  function stampTs(prevVal, nextVal, prevIso) {
    const was = (prevVal ?? '').toString().trim()
    const now = (nextVal ?? '').toString().trim()
    if (now === '') return undefined                 // cleared → drop its time
    if (was === now && prevIso) return prevIso        // unchanged → keep original
    return new Date().toISOString()                   // new or changed → now
  }

  const set = (k, v) => {
    setForm(p => {
      const prevTs = p.__ts || {}
      const iso = stampTs(p[k], v, prevTs[k])
      const nextTs = { ...prevTs }
      if (iso === undefined) delete nextTs[k]; else nextTs[k] = iso
      return { ...p, [k]: v, __ts: nextTs }
    })
  }

  // Production breakdown input: `field` is 'bags' or 'qty' for part `key`.
  // Updates that input and recomputes the part's Total (bags × quantity),
  // stamping each changed field's own entry time like set() does.
  // Production Summary fields are completely independent - editing them does NOT
  // affect the hourly log table or trigger auto-recalculation.
  const setProd = (key, field, v) => {
    const inputKey = `${key}_${field}`
    setForm(p => {
      const prevTs = p.__ts || {}
      const nextTs = { ...prevTs }
      const stamp = (k, oldV, newV) => {
        const iso = stampTs(oldV, newV, prevTs[k])
        if (iso === undefined) delete nextTs[k]; else nextTs[k] = iso
      }
      const next = { ...p, [inputKey]: v }
      next[key] = computeProdPart(next[`${key}_bags`], next[`${key}_qty`])
      stamp(inputKey, p[inputKey], v)
      stamp(key, p[key], next[key])
      next.__ts = nextTs
      return next
    })
  }

  // Fill the Startup / Packed Production rows from the hourly log:
  // No. of Bags = sum of the bags of the matching hours (always auto);
  // Quantity = the bag size used, unless the operator changed it;
  // Total = bags × quantity. Also keeps the combined startup /
  // packed_production totals (+ _bags) that Total Production and the sheet use.
  // Returns `p` itself when nothing changes (so no extra re-render / loop).
  function applyAutoProd(p) {
    const auto = computeAutoProduction(p.rows)
    const next = { ...p }
    const prevTs = p.__ts || {}
    const nextTs = { ...prevTs }
    let changed = false
    const put = (k, v) => {
      if ((next[k] ?? '') === v) return
      const iso = stampTs(next[k], v, prevTs[k])
      if (iso === undefined) delete nextTs[k]; else nextTs[k] = iso
      next[k] = v
      changed = true
    }
    AUTO_PROD_KEYS.forEach(k => {
      // If operator manually edited bags, don't overwrite it
      if (!next[`${k}_bags_manual`]) {
        put(`${k}_bags`, auto[k].bags)
      }
      if (!next[`${k}_qty_manual`]) put(`${k}_qty`, auto[k].size)
      put(k, computeProdPart(next[`${k}_bags`], next[`${k}_qty`]))
    })
    ;['startup', 'packed_production'].forEach(g => {
      put(g, sumParts(next[`${g}_25`], next[`${g}_50`]))
      put(`${g}_bags`, sumParts(next[`${g}_25_bags`], next[`${g}_50_bags`]))
      put(`${g}_qty`, '')   // one bag size no longer applies to the combined row
    })
    if (!changed) return p
    next.__ts = nextTs
    return next
  }

  // Re-run the auto-fill whenever the hourly Batch No. / bag columns change
  // (typed here or merged in from another operator). Not once the log sheet
  // for this date is saved (it is locked then).
  const autoProd = computeAutoProduction(safeForm.rows)
  const autoProdKey = JSON.stringify(autoProd)
  useEffect(() => {
    if (logAlreadySaved) return
    setForm(p => applyAutoProd(p))
  }, [autoProdKey, logAlreadySaved])   // eslint-disable-line react-hooks/exhaustive-deps


  const setRow = (i, field, val) => {
    // Record that this field was actively touched during an edit session, so a
    // clear-and-retype-same-value still counts as an edit (Option 2).
    if (rowEditing[i]) {
      const cur = rowTouchedRef.current[i] || new Set()
      cur.add(field)
      // A bag-column edit also changes the calculated Kg./Hour Production.
      if (KG_INPUT_FIELDS.includes(field)) cur.add('kg_per_hr')
      rowTouchedRef.current[i] = cur
    }
    // Reflect this hour's shift in the read-only Shift box.
    setLastActiveHour(TIME_SLOTS[i])
    setForm(p => {
      const nextRows = p.rows.map((r, idx) => {
        if (idx !== i) return r
        const prevTs = r.__ts || {}
        const iso = stampTs(r[field], val, prevTs[field])
        const nextTs = { ...prevTs }
        if (iso === undefined) delete nextTs[field]; else nextTs[field] = iso
        const next = {
          ...r,
          [field]: val,
          __ts: nextTs,
          // Editing a saved hour un-saves it so the ✓ reverts to 💾
          // and the hour can be re-saved (last-write-wins).
          saved: false,
        }
        // Kg./Hour Production is calculated from the four bag columns.
        if (KG_INPUT_FIELDS.includes(field)) {
          const kg = computeKgPerHr(next)
          const kgIso = stampTs(r.kg_per_hr, kg, prevTs.kg_per_hr)
          if (kgIso === undefined) delete nextTs.kg_per_hr; else nextTs.kg_per_hr = kgIso
          next.kg_per_hr = kg
        }
        return next
      })

      // Update range warning for this cell if it's a tracked field
      if (RANGE_FIELDS.has(field)) {
        const num = parseFloat(val)
        const isNum = !isNaN(num) && val.toString().trim() !== ''
        const range = isNum ? getRollingRange(i, field, nextRows) : null
        let warn = null
        if (range && isNum) {
          if (num > range.max) warn = 'high'
          else if (num < range.min) warn = 'low'
        }
        setRowWarnings(prev => ({
          ...prev,
          [i]: { ...(prev[i] || {}), [field]: warn },
        }))
        // If the corrected value is now in range, check if ALL warnings for
        // this row are cleared — if so, remove the proceeded flag so the row
        // resets cleanly for future out-of-range entries.
        if (!warn) {
          setRowWarnings(prev => {
            const rowW = { ...(prev[i] || {}), [field]: null }
            const anyWarn = Object.values(rowW).some(w => w)
            if (!anyWarn) {
              setRowProceeded(pp => {
                if (!pp[i]) return pp
                const next = { ...pp }; delete next[i]; return next
              })
            }
            return { ...prev, [i]: rowW }
          })
        } else {
          setRowWarnings(prev => ({
            ...prev,
            [i]: { ...(prev[i] || {}), [field]: warn },
          }))
        }
      }

      return { ...p, rows: nextRows }
    })
  }


  // Toggle a maintenance option for hour i. Selecting stamps that option's OWN
  // timestamp (now); unselecting clears it. Both options are independent — the
  // user can select one, the other, or both. Editing un-saves the hour.
  const toggleMaintenance = (i, optKey) => {
    // Touching maintenance during an edit session counts as an edit (Option 2).
    if (rowEditing[i]) {
      const cur = rowTouchedRef.current[i] || new Set()
      cur.add('maintenance')
      rowTouchedRef.current[i] = cur
    }
    // Reflect this hour's shift in the read-only Shift box.
    setLastActiveHour(TIME_SLOTS[i])
    setForm(p => ({
      ...p,
      rows: p.rows.map((r, idx) => {
        if (idx !== i) return r
        const m = { ...(r.maintenance || { shifter_screen: '', atomizer_water: '' }) }
        m[optKey] = m[optKey] ? '' : new Date().toISOString()   // toggle: set now / clear
        return { ...r, maintenance: m, saved: false }
      }),
    }))
  }


  // ── Cross-device load / shift handover ──────────────────────
  // MERGE any non-expired remote hours for this (dryer, date) into the form
  // WITHOUT destroying the locally-restored draft. Purely ADDITIVE: a local row
  // that already has data is ALWAYS kept (that is the operator's own in-progress
  // or earlier work), while a remote hour fills a slot ONLY when the local row
  // for that slot is completely empty.
  //
  // This is pulled into a reusable function (instead of living inside the mount
  // effect) so it can run BOTH on mount/date-change AND on a short poll — that
  // way, when Operator A saves hours 08:00–11:00 and Operator B is already on
  // the page (same dryer + date, same OR different shift), Operator B's empty
  // slots fill in within a few seconds without a manual refresh. The data is
  // keyed on (dryer, date) only, so Day and Night operators see each other's
  // saved hours and the data survives a shift change.
  const mergeRemoteHours = useRef(null)
  mergeRemoteHours.current = async (cancelledRef) => {
    if (!supabaseReady || !supabase) return
    if (!form.date) return

    const cutoff = new Date(Date.now() - 36 * 60 * 60 * 1000).toISOString()
    // Pull EVERY non-expired saved hour for this dryer + date, regardless of
    // shift. Ordering by last_saved_at ascending means that when the same hour
    // was saved under different shifts, the most recently saved record wins (it
    // is applied last into byHour).
    let data = null
    try {
      const res = await supabase
        .from('dryer_hourly_draft')
        .select('hour, shift, values, operator, last_saved_at')
        .eq('dryer_type', dryerType)
        .eq('log_date', form.date)
        .gt('last_saved_at', cutoff)
        .order('last_saved_at', { ascending: true })
      if (res.error) return
      data = res.data
    } catch {
      // Transient network failure during a poll — ignore and try again next tick.
      return
    }

    if ((cancelledRef && cancelledRef.cancelled) || !data) return

    // Skip rows that were FINALIZED by a "Save Log Sheet" submission
    // (values.__finalized === true). Those hours now live permanently in
    // dryer_logs; they must NOT be re-pulled into any operator's blank form
    // (the reset must stay empty, for this operator and every other). They stay
    // in the table so Production → Activity keeps showing them for 36h — only
    // the operator-form merge ignores them.
    // Index remote rows by hour for THIS exact log_date. We do NOT filter by
    // shift here: the yesterday-bleed bug is fully fixed by clearing the hourly
    // rows when the selected date changes (see the date-change effect), so no
    // shift gate is needed. Filtering on shift wrongly HID legitimately-filled
    // rows that were saved under the old manual-shift logic with a shift value
    // that doesn't match the hour's auto-shift (e.g. 23:00 saved as 'Day'),
    // which is why 23:00 vanished on localhost. The exact log_date match plus
    // last_saved_at ordering already guarantee the right rows; when the same
    // (hour) exists more than once, the most recently saved record wins.
    const byHour = {}
    data.forEach(r => {
      if (r && r.values && r.values.__finalized) return
      byHour[r.hour] = r
    })

    // Merge: keep every local row that has ANY data; only fill a truly-empty
    // local slot from a matching remote hour. NEVER blank a populated row.
    //
    // IMPORTANT: `maintenance` is an OBJECT ({ shifter_screen, atomizer_water }),
    // not a string. An earlier version compared every field with
    // `(r[k] ?? '') === ''`, which is ALWAYS false for the maintenance object —
    // so EVERY row (even a blank one) counted as non-empty and the merge never
    // filled any slot. That is why a second operator saw nothing. We now skip
    // the bookkeeping keys AND treat `maintenance` specially: the row counts as
    // empty only when both maintenance options are also unset.
    const rowIsEmpty = r => {
      if (!r) return true
      const skip = new Set(['timestamp', 'saved', '__ts', 'maintenance', 'operator_name'])
      const scalarsEmpty = Object.keys(emptyRow()).every(
        k => skip.has(k) || (r[k] ?? '') === ''
      )
      const m = r.maintenance || {}
      const maintenanceEmpty = !m.shifter_screen && !m.atomizer_water
      return scalarsEmpty && maintenanceEmpty
    }

    // Build a merged-in row from a remote record (shared, already-saved hour).
    const fromRemote = (remote) => {
      const base = emptyRow()
      const v = remote.values || {}
      return {
        ...base,
        ...v,
        // Preserve per-field entry times from the shared draft so unchanged
        // fields keep their ORIGINAL timestamp across reloads/handover.
        __ts: (v && v.__ts && typeof v.__ts === 'object') ? v.__ts : {},
        // remote rows represent an already-shared (saved) hour
        saved: true,
        // Track the shared save time so a LATER remote edit (newer
        // last_saved_at) can be detected and pulled in below.
        __last_saved_at: remote.last_saved_at || '',
      }
    }

    setForm(p => {
      let changed = false
      const nextRows = TIME_SLOTS.map((slot, idx) => {
        const prev = p.rows[idx]
        const remote = byHour[slot]

        // Empty local slot → fill from remote if present (original additive
        // live-share behavior: a hour another operator saved appears here).
        if (rowIsEmpty(prev)) {
          if (!remote) return prev || emptyRow()
          changed = true
          return fromRemote(remote)
        }

        // Local row HAS data. Normally we keep it as-is. But we must also
        // propagate an EDIT another operator made to a hour this operator
        // already has — otherwise edited values never reach the other operator.
        // Overwrite ONLY when ALL of these hold, so we never clobber work in
        // progress:
        //   • there is a matching remote row,
        //   • this row is NOT currently being edited here (rowEditing[idx]),
        //   • this row is already saved (not a fresh local draft being typed),
        //   • the remote was saved STRICTLY LATER than what we last pulled
        //     (remote.last_saved_at > local __last_saved_at) → a genuine newer
        //     edit, not the same record we already show.
        if (
          remote &&
          !rowEditing[idx] &&
          prev && prev.saved &&
          remote.last_saved_at &&
          String(remote.last_saved_at) > String(prev.__last_saved_at || '')
        ) {
          changed = true
          return fromRemote(remote)
        }

        // Otherwise keep the local row untouched (in-progress / being edited /
        // not newer remotely).
        return prev
      })
      // Avoid a needless state update (and re-render) when nothing new arrived.
      if (!changed) return p

      // Restore row warnings and proceeded state from saved __cautions
      // so underlines appear on out-of-range values when rows are reloaded
      const restoredWarnings = {}
      const restoredProceeded = {}
      nextRows.forEach((row, idx) => {
        if (row && row.__cautions && typeof row.__cautions === 'object') {
          restoredWarnings[idx] = row.__cautions
          restoredProceeded[idx] = true
        }
      })
      if (Object.keys(restoredWarnings).length) {
        setRowWarnings(prev => ({ ...prev, ...restoredWarnings }))
        setRowProceeded(prev => ({ ...prev, ...restoredProceeded }))
      }

      return { ...p, rows: nextRows }
    })
  }

  // Run the merge on mount and whenever the (dryer, date) changes, then keep it
  // fresh with a short poll so an operator who leaves the page open still sees
  // hours saved by the other operator (day/night handover included). The poll
  // is additive and cheap — a single filtered query every 15s — and it stops
  // when the section is unmounted or the date is cleared.
  useEffect(() => {
    if (!supabaseReady || !supabase) return
    if (!form.date) return

    // If the DATE actually changed from a previous (different) date, clear all
    // 24 hourly rows first so the previous date's rows — especially the
    // 00:00–07:00 night tail — do NOT linger into the newly-selected date.
    // mergeRemoteHours then re-fills only from THIS date's shared data. A reload
    // on the SAME date is NOT a change, so an in-progress draft is preserved.
    if (rowsDateRef.current && rowsDateRef.current !== form.date) {
      setForm(p => ({ ...p, rows: TIME_SLOTS.map(() => emptyRow()) }))
      setRowSaving({})
      setRowErrors({})
      setRowEditing({})
      rowSnapshotRef.current = {}
      rowTouchedRef.current = {}
      setRowWarnings({})
      setRowProceeded({})
      setProceededTooltip({})
    }
    rowsDateRef.current = form.date

    const loadKey = `${dryerType}|${form.date}`
    loadedKeyRef.current = loadKey

    const cancelledRef = { cancelled: false }

    // Immediate merge for this (dryer, date).
    mergeRemoteHours.current(cancelledRef)

    // Poll every 15s so newly-saved hours from the other operator appear
    // without a manual refresh.
    const intervalId = setInterval(() => {
      mergeRemoteHours.current(cancelledRef)
    }, 15000)

    // Re-merge when the tab/app regains focus (operator returns to the page).
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        mergeRemoteHours.current(cancelledRef)
      }
    }
    document.addEventListener('visibilitychange', onVisible)

    return () => {
      cancelledRef.cancelled = true
      clearInterval(intervalId)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [dryerType, form.date])  // eslint-disable-line react-hooks/exhaustive-deps

  // ── Fetch yesterday's rows for rolling-average range check ───────────────
  useEffect(() => {
    yesterdayRowsRef.current = {}
    setRowWarnings({})
    setRowProceeded({})
    setProceededTooltip({})
    if (!supabaseReady || !supabase || !form.date) return

    // Compute yesterday's date string (form.date is 'YYYY-MM-DD')
    const d = new Date(form.date)
    d.setDate(d.getDate() - 1)
    const yyyy = d.getFullYear()
    const mm   = String(d.getMonth() + 1).padStart(2, '0')
    const dd   = String(d.getDate()).padStart(2, '0')
    const prevDate = `${yyyy}-${mm}-${dd}`

    // Fetch from dryer_logs first (finalized), then dryer_hourly_draft (live)
    // so we always use the best available previous-day data.
    ;(async () => {
      // Try finalized log first
      try {
        const { data } = await supabase
          .from('dryer_logs')
          .select('log_rows')
          .eq('dryer_type', dryerType)
          .eq('date', prevDate)
          .maybeSingle()
        if (data && Array.isArray(data.log_rows) && data.log_rows.length > 0) {
          const byHour = {}
          data.log_rows.forEach((r, idx) => {
            if (r) byHour[TIME_SLOTS[idx]] = r
          })
          yesterdayRowsRef.current = byHour
          return
        }
      } catch { /* fall through to draft */ }

      // Fall back to hourly drafts
      try {
        const { data } = await supabase
          .from('dryer_hourly_draft')
          .select('hour, values')
          .eq('dryer_type', dryerType)
          .eq('log_date', prevDate)
        if (data && data.length > 0) {
          const byHour = {}
          data.forEach(r => { if (r && r.hour) byHour[r.hour] = r.values || {} })
          yesterdayRowsRef.current = byHour
        }
      } catch { /* no yesterday data — range check simply won't fire */ }
    })()
  }, [dryerType, form.date])  // eslint-disable-line react-hooks/exhaustive-deps
  // ADDITIVE: Save Log Sheet (handleSubmit → dryer_logs) is unchanged.
  async function saveRow(i) {
    const hour = TIME_SLOTS[i]

    // Clear any prior error for this row
    setRowErrors(prev => {
      const next = { ...prev }
      delete next[i]
      return next
    })

    if (!supabaseReady || !supabase) {
      setRowErrors(prev => ({ ...prev, [i]: 'Supabase not configured.' }))
      return
    }
    if (!form.date) {
      setRowErrors(prev => ({ ...prev, [i]: 'Set the production date first.' }))
      return
    }
    // Shift is now AUTO-derived from the hour (08:00–19:00 → Day, 20:00–07:00 →
    // Night), so the operator no longer has to select it before saving. The
    // dropdown selection does NOT change a row's stored shift — the hour does.
    const rowShift = shiftForHour(hour)

    const row = (form.rows && form.rows[i]) ? form.rows[i] : emptyRow()
    const { timestamp: _ts, saved: _sv, ...fields } = row
    const ts = stamp12hr()
    const nowIso = new Date().toISOString()   // SAME instant the `ts` string represents
    // The operator who pressed Save for THIS hour = the logged-in user's name
    // (falls back to the form's Operator box, then the row's existing value).
    const savedBy = userName || form.operator || fields.operator_name || ''

    setRowSaving(prev => ({ ...prev, [i]: true }))

    // History-safe save (FEAT-001, design §9a). `__hist`/`__events`/`__ts` ride
    // inside `fields` (captured by the ...fields destructure). A plain per-hour
    // Save must NOT lose them and must NOT append an `edit` event:
    //   • FIRST save of an hour (no existing __events) → seed exactly one
    //     {type:'save', ts: nowIso} captured at the same instant as `ts`.
    //   • re-save of an already-saved/edited hour → route through the SAME
    //     read-before-write + mergeHistoryByTs path as Save Changes so a stale
    //     in-memory row cannot overwrite newer history (D6/AT7). The flat value
    //     still follows last-write-wins (unchanged operator-facing behavior).
    const existingEvents = Array.isArray(fields.__events) ? fields.__events : []

    // Capture any range warnings active at save time for the 11 tracked fields.
    // Stored as __cautions: { fieldKey: 'high'|'low' } inside the values object
    // so the Google Sheets sync can append a note next to the cell value.
    // Only written when warnings exist; omitted entirely when the row is clean.
    const cautionsAtSave = {}
    const rowW = rowWarnings[i] || {}
    Object.keys(rowW).forEach(function(fk) {
      if (rowW[fk]) cautionsAtSave[fk] = rowW[fk]
    })

    const localValues = {
      ...fields,
      __events: existingEvents.length ? existingEvents : [{ type: 'save', ts: nowIso }],
      operator_name: savedBy,
      timestamp: ts,
      ...(Object.keys(cautionsAtSave).length ? { __cautions: cautionsAtSave } : {}),
    }

    // Wrap the whole network call in try/catch. supabase-js RESOLVES with
    // { error } for a clean PostgREST error, but it REJECTS (throws) when the
    // HTTP request itself fails — e.g. a dropped mobile connection surfaces as
    // "TypeError: Failed to fetch". Without this catch, that rejection would be
    // unhandled: the spinner would stick, no error would show, and the user
    // could not tell the save failed. We catch it, show a meaningful message,
    // clear the spinner, and — crucially — NEVER touch form.rows, so every
    // entered value stays intact and the row remains re-savable.
    let err = null
    let saveTokenRef = null   // the last_saved_at we write, stored on the row below
    try {
      // Re-read persisted history so a re-save merges (not clobbers) any newer
      // edit from another device. A never-before-saved hour reads nothing and
      // simply uses the seeded localValues. Read errors are non-fatal here — we
      // fall back to the local values (same as before this feature).
      let mergedValues = localValues
      try {
        const readRes = await supabase
          .from('dryer_hourly_draft')
          .select('values')
          .match({ dryer_type: dryerType, log_date: form.date, hour, shift: rowShift })
          .maybeSingle()
        if (readRes && !readRes.error && readRes.data && readRes.data.values) {
          mergedValues = mergeHistoryByTs(readRes.data.values, localValues)
        }
      } catch {
        // Transient read failure — proceed with the local values.
      }

      const savedToken = new Date().toISOString()
      saveTokenRef = savedToken
      const res = await supabase
        .from('dryer_hourly_draft')
        .upsert(
          {
            dryer_type: dryerType,
            log_date: form.date,
            hour,
            shift: rowShift,
            operator: form.operator || userName || null,
            // timestamp is display-only (en-IN); never used for expiry/order.
            // operator_name = who pressed Save for this hour (per-row).
            values: mergedValues,
            updated_at: savedToken,
            last_saved_at: savedToken,
          },
          // Identity now includes shift, matching the Google Sheet row key
          // (H|date|shift|hour) and the widened Supabase unique key (migration
          // 037). Day and Night for the same (dryer, date, hour) are distinct
          // records and never overwrite each other.
          { onConflict: 'dryer_type,log_date,hour,shift' }
        )
      err = res && res.error ? res.error : null
    } catch (e) {
      // Network/transport failure (e.g. "Failed to fetch") or any thrown error.
      err = e
    }

    setRowSaving(prev => {
      const next = { ...prev }
      delete next[i]
      return next
    })

    if (err) {
      // Do NOT mark the row saved and do NOT touch form.rows — leave every
      // entered value intact and the row re-savable for retry.
      const msg = (err && err.message)
        ? err.message
        : (typeof err === 'string' ? err : 'Save failed. Please check your connection and try again.')
      setRowErrors(prev => ({ ...prev, [i]: msg }))
      return
    }

    // Success — stamp timestamp + operator name + mark saved locally, and keep
    // the seeded/merged history (__events/__hist/__ts) on the local row so a
    // later re-save or edit builds on it. Guard the rows map so a transient
    // malformed state can never throw here.
    setForm(p => ({
      ...p,
      rows: (Array.isArray(p.rows) ? p.rows : []).map((r, idx) =>
        idx === i
          ? {
              ...(r || emptyRow()),
              __events: localValues.__events,
              __hist: (localValues.__hist && typeof localValues.__hist === 'object' && !Array.isArray(localValues.__hist))
                ? localValues.__hist
                : (r && r.__hist) || {},
              operator_name: savedBy,
              timestamp: ts,
              // Out-of-limit flags captured at save time ({field: 'high'|'low'}),
              // kept on the row so "Save Log Sheet" stores them in log_rows and
              // the records view can underline those values. undefined = clean.
              __cautions: localValues.__cautions,
              // Baseline shared save time so the poll doesn't re-pull our own
              // just-saved record as if it were a newer remote edit.
              __last_saved_at: saveTokenRef || '',
              saved: true,
            }
          : r
      ),
    }))
    showToast('Data saved successfully')
    // ── RECALCULATE PRODUCTION SUMMARY ──
    // After successfully saving a new hourly entry, recalculate the production
    // summary to pick up the new values. This ensures the totals reflect all
    // saved hourly data when synced to Google Sheets.
    setForm(p => applyAutoProd(p))
  }


  // ── Edit mode (FEAT-001, design §8) ─────────────────────────
  // Edit is offered only on a saved, non-finalized row (A1 / Option A). Entering
  // edit mode snapshots the current row so Cancel can restore it byte-for-byte.
  function startEdit(i) {
    const row = (form.rows && form.rows[i]) ? form.rows[i] : emptyRow()
    if (!row.saved || row.__finalized) return
    rowSnapshotRef.current[i] = JSON.parse(JSON.stringify(row))
    rowTouchedRef.current[i] = new Set()   // fresh touched-field tracking for this session
    setRowErrors(prev => {
      const next = { ...prev }
      delete next[i]
      return next
    })
    setRowEditing(prev => ({ ...prev, [i]: true }))
  }

  // Cancel (A4): restore the row from the pre-edit local snapshot; write
  // nothing. Falls back to flipping saved:true if no snapshot exists.
  function cancelEdit(i) {
    const snap = rowSnapshotRef.current[i]
    setForm(p => ({
      ...p,
      rows: (Array.isArray(p.rows) ? p.rows : []).map((r, idx) =>
        idx === i
          ? (snap ? JSON.parse(JSON.stringify(snap)) : { ...(r || emptyRow()), saved: true })
          : r
      ),
    }))
    delete rowSnapshotRef.current[i]
    delete rowTouchedRef.current[i]
    setRowErrors(prev => {
      const next = { ...prev }
      delete next[i]
      return next
    })
    setRowEditing(prev => {
      const next = { ...prev }
      delete next[i]
      return next
    })
  }

  // Restore a row to a clean non-editing end-state from a freshly-read persisted
  // `values` snapshot (the no-op Save Changes end-state, design §8). Identical
  // to Cancel in effect, but sourced from the authoritative fresh read rather
  // than the pre-edit snapshot.
  function restoreFromPersisted(i, persistedValues) {
    const base = emptyRow()
    const v = (persistedValues && typeof persistedValues === 'object') ? persistedValues : {}
    const restored = {
      ...base,
      ...v,
      maintenance: (v.maintenance && typeof v.maintenance === 'object' && !Array.isArray(v.maintenance))
        ? { shifter_screen: '', atomizer_water: '', ...v.maintenance }
        : { shifter_screen: '', atomizer_water: '' },
      __ts: (v.__ts && typeof v.__ts === 'object' && !Array.isArray(v.__ts)) ? v.__ts : {},
      __hist: (v.__hist && typeof v.__hist === 'object' && !Array.isArray(v.__hist)) ? v.__hist : {},
      __events: Array.isArray(v.__events) ? v.__events : [],
      saved: true,
    }
    setForm(p => ({
      ...p,
      rows: (Array.isArray(p.rows) ? p.rows : []).map((r, idx) => (idx === i ? restored : r)),
    }))
    delete rowSnapshotRef.current[i]
    delete rowTouchedRef.current[i]
    setRowEditing(prev => {
      const next = { ...prev }
      delete next[i]
      return next
    })
  }

  // Save Changes commit (FEAT-001, design §6/§7). Read-before-write + no-op gate
  // against the FRESH persisted values + history merge-by-ts, GUARDED on
  // last_saved_at (optimistic version token — no schema column). Bounded to 3
  // attempts; on guard exhaustion the operator's values are kept intact and
  // nothing is written (non-destructive conflict).
  async function saveRowChanges(i) {
    const hour = TIME_SLOTS[i]

    setRowErrors(prev => {
      const next = { ...prev }
      delete next[i]
      return next
    })

    if (!supabaseReady || !supabase) {
      setRowErrors(prev => ({ ...prev, [i]: 'Supabase not configured.' }))
      return
    }
    if (!form.date) {
      setRowErrors(prev => ({ ...prev, [i]: 'Set the production date first.' }))
      return
    }
    // Shift is AUTO-derived from the hour (hour always decides), so no manual
    // shift selection is required to save an edit.
    const rowShift = shiftForHour(hour)

    const row = (form.rows && form.rows[i]) ? form.rows[i] : emptyRow()
    const { timestamp: _ts, saved: _sv, ...localFields } = row
    const savedBy = userName || form.operator || localFields.operator_name || ''
    const identity = { dryer_type: dryerType, log_date: form.date, hour, shift: rowShift }

    // Option 2: fields the operator ACTIVELY TOUCHED this session (even if the
    // value ended up identical) count as edits. Snapshot the touched set now;
    // it is unioned with the real value-diff below. Only history-tracked fields
    // qualify (a stray touch of a non-tracked field is ignored by the union).
    const touchedFields = rowTouchedRef.current[i] instanceof Set
      ? new Set(rowTouchedRef.current[i])
      : new Set()

    setRowSaving(prev => ({ ...prev, [i]: true }))

    const MAX_ATTEMPTS = 3
    let resultMsg = null       // non-null → error message to surface
    let noOp = false
    let noOpSnapshot = null     // freshly-read persisted values for the no-op end-state

    try {
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        // (1) Re-read persisted values + last_saved_at by identity.
        const readRes = await supabase
          .from('dryer_hourly_draft')
          .select('values,last_saved_at')
          .match(identity)
          .maybeSingle()
        if (readRes && readRes.error) { resultMsg = readRes.error.message || 'Could not read the latest saved data.'; break }

        const persisted = (readRes && readRes.data && readRes.data.values) ? readRes.data.values : {}
        const persistedToken = readRes && readRes.data ? readRes.data.last_saved_at : null

        // (2) Determine the fields to record as edited:
        //   • the real value diff vs the fresh persisted values, UNION
        //   • the fields the operator actively touched this session (Option 2),
        //     restricted to history-tracked fields.
        // No-op ONLY when the operator touched nothing AND nothing differs — so
        // opening Edit and immediately Saving (with no interaction) still writes
        // nothing, but clearing + retyping the SAME value DOES record an edit.
        const changed = computeRowDiff(persisted, localFields)
        const validTouched = new Set([...HISTORY_SCALAR_FIELDS, 'maintenance'])
        touchedFields.forEach(f => { if (validTouched.has(f)) changed.add(f) })
        if (changed.size === 0) { noOp = true; noOpSnapshot = persisted; break }

        // (3) One shared commit instant. The ORDER here is critical:
        //
        //   a) seed legacy originals FROM THE PERSISTED snapshot — this must see
        //      the OLD values and the OLD __ts so __events[0] = the original
        //      save time and __hist[field][0] = the OLD value at its OLD time.
        //      (If we seeded after overlaying the new values, the "original"
        //      would wrongly capture the new value/edit time — the cause of the
        //      "only edited timestamp" and "no previous value" bugs.)
        //   b) THEN overlay the operator's new flat values + new __ts.
        //   c) THEN applyEdit appends {v:new, ts:commitIso} to __hist[field] and
        //      one {type:'edit', ts:commitIso} to __events.
        //   d) THEN merge-by-ts against the fresh persisted history.
        const commitIso = new Date().toISOString()

        // Base = persisted snapshot (old values, old __ts, existing history).
        let local = {
          ...persisted,
          operator_name: savedBy,
          __hist: (persisted && persisted.__hist && typeof persisted.__hist === 'object' && !Array.isArray(persisted.__hist))
            ? persisted.__hist
            : {},
          __events: Array.isArray(persisted && persisted.__events) ? persisted.__events : [],
          __ts: (persisted && persisted.__ts && typeof persisted.__ts === 'object' && !Array.isArray(persisted.__ts))
            ? { ...persisted.__ts }
            : {},
        }
        // operator_name/timestamp preserved; keep the persisted display timestamp.
        if (persisted && persisted.timestamp !== undefined) local.timestamp = persisted.timestamp
        else local.timestamp = localFields.timestamp

        // (3a) Seed originals from the PERSISTED (old) state.
        local = seedLegacyHistory(local, commitIso, changed)

        // (3b) Overlay the operator's new flat values for the changed fields,
        //      and record each changed field's new __ts as commitIso.
        const nextTs = { ...local.__ts }
        changed.forEach(f => {
          if (f === 'maintenance') {
            local.maintenance = (localFields.maintenance && typeof localFields.maintenance === 'object' && !Array.isArray(localFields.maintenance))
              ? localFields.maintenance
              : { shifter_screen: '', atomizer_water: '' }
          } else {
            local[f] = localFields[f] === undefined ? '' : localFields[f]
          }
          nextTs[f] = commitIso
        })
        local.__ts = nextTs

        // (3c) Append the new value to each changed field's history + one edit event.
        local = applyEdit(local, changed, commitIso, localFields)

        // (3d) Union-merge history against the fresh persisted history.
        local = mergeHistoryByTs(persisted, local)

        // Inject range cautions at save time — mirrors saveRow logic.
        const changesRowW = rowWarnings[i] || {}
        const changesCautions = {}
        Object.keys(changesRowW).forEach(function(fk) {
          if (changesRowW[fk]) changesCautions[fk] = changesRowW[fk]
        })
        if (Object.keys(changesCautions).length) {
          local.__cautions = changesCautions
        } else {
          delete local.__cautions
        }

        // (4) Guarded upsert on last_saved_at (optimistic version token).
        const newToken = new Date().toISOString()
        let q = supabase
          .from('dryer_hourly_draft')
          .update({
            operator: form.operator || userName || null,
            values: local,
            updated_at: newToken,
            last_saved_at: newToken,
          })
          .match(identity)
        q = persistedToken === null ? q.is('last_saved_at', null) : q.eq('last_saved_at', persistedToken)
        const upRes = await q.select('last_saved_at')
        if (upRes && upRes.error) { resultMsg = upRes.error.message || 'Save failed.'; break }

        const rows = (upRes && Array.isArray(upRes.data)) ? upRes.data : []
        if (rows.length > 0) {
          // Committed. Persist the merged history to local state and exit edit.
          const committed = local
          setForm(p => ({
            ...p,
            rows: (Array.isArray(p.rows) ? p.rows : []).map((r, idx) =>
              idx === i
                ? {
                    ...(r || emptyRow()),
                    ...localFields,
                    operator_name: committed.operator_name,
                    timestamp: committed.timestamp,
                    __ts: committed.__ts,
                    __hist: committed.__hist,
                    __events: committed.__events,
                    __cautions: committed.__cautions,
                    // Record the new shared save time as our baseline so the
                    // poll does not treat our own just-committed edit as a
                    // newer remote change and re-pull it.
                    __last_saved_at: newToken,
                    saved: true,
                  }
                : r
            ),
          }))
          delete rowSnapshotRef.current[i]
          setRowEditing(prev => {
            const next = { ...prev }
            delete next[i]
            return next
          })
          setRowSaving(prev => {
            const next = { ...prev }
            delete next[i]
            return next
          })
          showToast('Changes saved successfully')
          // ── RECALCULATE PRODUCTION SUMMARY ──
          // After successfully saving the edited row, recalculate the production
          // summary to pick up the new values (fixes the bug where edited data
          // was not reflected in the summary). This ensures the totals are correct
          // when synced to Google Sheets.
          setForm(p => applyAutoProd(p))
          return
        }
        // Zero rows → guard mismatch (another device committed). Loop and retry.
      }
    } catch (e) {
      resultMsg = (e && e.message) ? e.message : 'Save failed. Please check your connection and try again.'
    }

    setRowSaving(prev => {
      const next = { ...prev }
      delete next[i]
      return next
    })

    if (noOp) {
      // TRUE no-op: wrote nothing. Return the row to a clean non-editing
      // end-state sourced from the freshly-read persisted snapshot (design §8).
      // Show a toast so the operator gets clear feedback — otherwise exiting
      // edit mode silently looks like the Save Changes button "did nothing"
      // (e.g. after backspacing a value and retyping the SAME value, which is
      // correctly detected as no change and must not create a new timestamp).
      restoreFromPersisted(i, noOpSnapshot)
      showToast('No changes to save')
      return
    }

    if (resultMsg) {
      // Query/upsert error — keep the row editable with values intact.
      setRowErrors(prev => ({ ...prev, [i]: resultMsg }))
      return
    }

    // Guard exhaustion after the bounded retries: non-destructive conflict.
    // Keep the operator's entered values and edit mode intact; write nothing.
    setRowErrors(prev => ({
      ...prev,
      [i]: 'This hour was changed on another device — review and Save Changes again.',
    }))
  }


  // A single hourly row counts as "filled" when it has ANY operator-entered
  // data. Mirrors the merge's rowIsEmpty notion: ignore bookkeeping keys and
  // treat maintenance (an object) specially (filled when either option is set).
  function hourRowFilled(r) {
    if (!r) return false
    const skip = new Set(['timestamp', 'saved', '__ts', '__hist', '__events', '__last_saved_at', 'maintenance', 'operator_name'])
    const anyScalar = Object.keys(emptyRow()).some(
      k => !skip.has(k) && (r[k] ?? '').toString().trim() !== ''
    )
    const m = r.maintenance || {}
    const maintSet = !!(m.shifter_screen || m.atomizer_water)
    return anyScalar || maintSet
  }

  // True only when ALL 24 hourly rows have data. "Save Log Sheet" is allowed
  // ONLY then (this gate is for the Save Log Sheet button ONLY — the per-hour
  // row Save button is unaffected and can still save a single hour anytime).
  function allHoursFilled() {
    const rows = Array.isArray(safeForm.rows) ? safeForm.rows : []
    if (rows.length < TIME_SLOTS.length) return false
    return TIME_SLOTS.every((_, i) => hourRowFilled(rows[i]))
  }

  // Count of filled hours, for the operator-facing "fill all hours" message.
  function filledHourCount() {
    const rows = Array.isArray(safeForm.rows) ? safeForm.rows : []
    return TIME_SLOTS.reduce((n, _, i) => n + (hourRowFilled(rows[i]) ? 1 : 0), 0)
  }


  // Hours that must be saved (or cancelled) before "Save Log Sheet": a row in
  // Edit mode, or a row with data whose latest change was never saved. Saving
  // the log sheet with such an hour stored the operator's UNSAVED local copy
  // (e.g. Old Dryer 13 Nov 08:00 lost its bag values), so it is blocked.
  function unsavedHours() {
    const rows = Array.isArray(safeForm.rows) ? safeForm.rows : []
    return TIME_SLOTS.filter((slot, i) => {
      const r = rows[i]
      if (rowEditing[i]) return true
      return hourRowFilled(r) && !(r && r.saved)
    })
  }

  // The 24 hours to store with the log sheet, taken from the SERVER's saved
  // hours (dryer_hourly_draft — what every operator saved / edited, the same
  // data Production Activity shows), never from this browser's possibly stale
  // copy. Latest save per hour wins. An hour the server does not have keeps the
  // local row. Throws when the server cannot be read.
  async function loadSavedHoursForLog() {
    const { data, error: loadErr } = await supabase
      .from('dryer_hourly_draft')
      .select('hour, values, last_saved_at')
      .eq('dryer_type', form.dryer_type)
      .eq('log_date', form.date)
      .order('last_saved_at', { ascending: true })
    if (loadErr) throw loadErr
    const byHour = {}
    ;(data || []).forEach(d => { if (d && d.values && typeof d.values === 'object') byHour[d.hour] = d })
    const localRows = Array.isArray(form.rows) ? form.rows : []
    return TIME_SLOTS.map((slot, i) => {
      const d = byHour[slot]
      const local = localRows[i] && typeof localRows[i] === 'object' ? localRows[i] : emptyRow()
      if (!d) return local
      const v = { ...d.values }
      delete v.__finalized
      return {
        ...emptyRow(),
        ...v,
        last_saved_at: d.last_saved_at,  // preserve per-hour save timestamp
        maintenance: (v.maintenance && typeof v.maintenance === 'object' && !Array.isArray(v.maintenance))
          ? { shifter_screen: '', atomizer_water: '', ...v.maintenance }
          : { shifter_screen: '', atomizer_water: '' },
        saved: true,
      }
    })
  }

  // ── Repacking Details helpers ───────────────────────────────────────────
  function addRepackingRow() {
    setRepackingDetails(prev => [
      ...prev,
      { 
        old_material: '', old_bags: '', old_qty: '', old_total: '', old_total_manual: false,
        new_material: '', new_bags: '', new_qty: '', new_total: '', new_total_manual: false
      }
    ])
  }

  function calculateTotal(bags, qty) {
    const b = parseFloat(bags) || 0
    const q = parseFloat(qty) || 0
    return b * q
  }

  function updateRepackingRow(index, field, value) {
    setRepackingDetails(prev => {
      const updated = [...prev]
      const row = { ...updated[index] }

      // Check if updating a TOTAL field manually
      const isOldTotalField = field === 'old_total'
      const isNewTotalField = field === 'new_total'

      if (isOldTotalField) {
        row.old_total = value
        row.old_total_manual = true
      } else if (isNewTotalField) {
        row.new_total = value
        row.new_total_manual = true
      } else if (field === 'old_bags' || field === 'old_qty') {
        row[field] = value
        // Recalculate old_total if not manually edited
        if (!row.old_total_manual) {
          row.old_total = calculateTotal(row.old_bags, row.old_qty).toString()
        }
      } else if (field === 'new_bags' || field === 'new_qty') {
        row[field] = value
        // Recalculate new_total if not manually edited
        if (!row.new_total_manual) {
          row.new_total = calculateTotal(row.new_bags, row.new_qty).toString()
        }
      } else {
        row[field] = value
      }

      updated[index] = row
      return updated
    })
  }

  function deleteRepackingRow(index) {
    setRepackingDetails(prev => prev.filter((_, i) => i !== index))
  }

  async function handleSubmit(e) {
    e.preventDefault()

    if (!supabaseReady) {
      setError('Supabase not configured.')
      return
    }

    // Save Log Sheet is allowed ONLY when ALL 24 hourly rows are filled. The
    // per-hour row Save button is NOT affected by this — it can still save a
    // single hour at any time.
    if (!allHoursFilled()) {
      setError(`Fill all 24 hourly rows before saving the log sheet (${filledHourCount()}/${TIME_SLOTS.length} filled).`)
      return
    }

    const pending = unsavedHours()
    if (pending.length) {
      setError(`Save or cancel these hours before saving the log sheet: ${pending.join(', ')}.`)
      return
    }

    // ── Server-side duplicate guard ──────────────────────────────────────────
    // Re-check even if the UI banner already shows it — two operators could
    // both reach this point before either save completes.
    if (form.date) {
      setSaving(true)
      try {
        const { data: existing } = await supabase
          .from('dryer_logs')
          .select('id, operator, created_at')
          .eq('dryer_type', form.dryer_type)
          .eq('date', form.date)
          .limit(1)
          .maybeSingle()
        if (existing) {
          const when = existing.created_at
            ? new Date(existing.created_at).toLocaleString('en-IN', {
                day: '2-digit', month: 'short', year: 'numeric',
                hour: '2-digit', minute: '2-digit', hour12: true,
                timeZone: 'Asia/Kolkata',
              })
            : ''
          setLogAlreadySaved({ operator: existing.operator, created_at: existing.created_at })
          setError(
            `Log sheet for this date was already saved${existing.operator ? ` by ${existing.operator}` : ''}${when ? ` at ${when}` : ''}. Only one log sheet is allowed per dryer per day.`
          )
          setSaving(false)
          return
        }
      } catch (checkErr) {
        // If the check itself fails, still allow the save attempt — the DB
        // unique constraint (if present) is the final safety net.
        console.warn('Duplicate check failed:', checkErr)
      }
      setSaving(false)
    }

    setSaving(true)
    setError('')
    setSaved(false)

    let logRows
    try {
      logRows = await loadSavedHoursForLog()
    } catch {
      setSaving(false)
      setError('Could not load the saved hours from the server. Check your connection and try again.')
      return
    }
    // Totals over the hours actually being stored.
    const logTotals = computeDryerTotals(logRows)

    const { error: err } = await supabase
      .from('dryer_logs')
      .insert([
        {
          dryer_type: form.dryer_type,

          date: form.date || null,
          // Shift is no longer selected manually; it is auto-derived PER HOUR at
          // save time (shiftForHour). The bottom-form log spans both shifts, so
          // this record carries no single shift (null) — the per-hour shift
          // lives on each dryer_hourly_draft row / Google Sheet hourly row.
          shift: form.shift || null,

          id_blower_dp: form.id_blower_dp,
          id_blower_mr: form.id_blower_mr,

          fd_blower_dp: form.fd_blower_dp,
          fd_blower_mr: form.fd_blower_mr,

          chamber_dp: form.ifbd_dp,
          chamber_mr: form.ifbd_mr,

          fbd_pct_dp: form.fbd_pct_dp,
          fbd_pct_mr: form.fbd_pct_mr,

          batch_no: form.batch_no,

          calibration_due:
            form.calibration_due || null,

          calibration_sensors: CAL_SENSORS.reduce(
            (acc, s) => ({
              ...acc,
              [s.key]: {
                temp: form[`cal_${s.key}_temp`],
                sensor: form[`cal_${s.key}_sensor`],
              },
            }),
            {}
          ),

          // Production breakdown (entered) — sent so the sheet shows each part.
          // These are NUMERIC columns: send a number or null, never "" (an
          // empty string triggers "invalid input syntax for type numeric").
          // Each part: No. of Bags, Quantity (kg/bag), and Total (= bags × qty).
          fine_powder_bags:       numOrNull(form.fine_powder_bags),
          fine_powder_qty:        numOrNull(form.fine_powder_qty),
          fine_powder:            numOrNull(form.fine_powder),
          crust_papadi_bags:      numOrNull(form.crust_papadi_bags),
          crust_papadi_qty:       numOrNull(form.crust_papadi_qty),
          crust_papadi:           numOrNull(form.crust_papadi),
          startup_bags:           numOrNull(form.startup_bags),
          startup_qty:            numOrNull(form.startup_qty),
          startup:                numOrNull(form.startup),
          packed_production_bags: numOrNull(form.packed_production_bags),
          packed_production_qty:  numOrNull(form.packed_production_qty),
          packed_production:      numOrNull(form.packed_production),
          // Startup / Packed Production split by bag size (auto from the hourly log).
          ...AUTO_PROD_KEYS.reduce((acc, k) => ({
            ...acc,
            [`${k}_bags`]: numOrNull(form[`${k}_bags`]),
            [`${k}_qty`]:  numOrNull(form[`${k}_qty`]),
            [k]:           numOrNull(form[k]),
          }), {}),

          // Total Production of the Day = sum of the four parts (derived).
          total_production: computeTotalProduction(form),

          // Total Kg./Hour Production = sum of the 24 hourly Kg./Hour values.
          kg_per_hr_total: logTotals.kg,

          // Bag-count totals over all 24 hours.
          bags_per_hr_total:    logTotals.bags25,
          bags_per_hr_50_total: logTotals.bags50Any,
          bags_50_wt_total:     logTotals.bags50,
          bags_1000_wt_total:   logTotals.bags1000,

          incharge: form.incharge,
          operator: form.operator,

          log_rows: logRows,

          // Repacking details — array of repacking entries per day
          repacking_details: repackingDetails.length > 0 ? repackingDetails : null,

          // Per-field entry/change times for the bottom-form + calibration
          // fields { key: ISO }. The sheet sync renders each field's own
          // Timestamp from this and preserves unchanged fields' original time.
          // (Hourly per-field times ride inside each log_rows[i].__ts.)
          //
          // IMPORTANT key remap: the IFBD blower inputs use the form keys
          // 'ifbd_dp'/'ifbd_mr', but they are SAVED into the DB columns
          // 'chamber_dp'/'chamber_mr' (above). The sync trigger looks up the
          // timestamp by the DB column key, so we copy the IFBD times under the
          // chamber_* keys here — otherwise IFBD DP/MR would show no timestamp.
          field_ts: (function () {
            const t = { ...(form.__ts || {}) }
            if (t.ifbd_dp && !t.chamber_dp) t.chamber_dp = t.ifbd_dp
            if (t.ifbd_mr && !t.chamber_mr) t.chamber_mr = t.ifbd_mr
            return t
          })(),
        },
      ])

    setSaving(false)

    if (err) {
      // Postgres unique-constraint violation code is 23505.
      // Give a friendly message instead of the raw DB error.
      if (err.code === '23505' || (err.message && err.message.includes('unique'))) {
        setError('Log sheet for this date was already saved by another operator. Only one log sheet is allowed per dryer per day.')
        // Re-fetch to show the banner with the actual saved record's details.
        if (supabaseReady && supabase && form.date) {
          supabase
            .from('dryer_logs')
            .select('id, operator, created_at')
            .eq('dryer_type', form.dryer_type)
            .eq('date', form.date)
            .limit(1)
            .maybeSingle()
            .then(({ data }) => {
              if (data) setLogAlreadySaved({ operator: data.operator, created_at: data.created_at })
            })
        }
      } else {
        setError(err.message)
      }
    } else {
      setSaved(true)
      showToast('Log sheet saved successfully')
      // Mark this date as saved so the button locks immediately for
      // this operator and any other who reloads the same form.
      setLogAlreadySaved({ operator: form.operator, created_at: new Date().toISOString() })

      // Fire-and-forget email notification — does not block the save flow.
      if (supabaseReady && supabase) {
        supabase.functions.invoke('send-dryer-email', {
          body: {
            date:              form.date,
            dryer_type:        form.dryer_type,
            operator:          form.operator,
            incharge:          form.incharge,
            rows:              logRows,
            saved_at:          new Date().toISOString(),
            // Blower readings
            id_blower_dp:      form.id_blower_dp,
            id_blower_mr:      form.id_blower_mr,
            fd_blower_dp:      form.fd_blower_dp,
            fd_blower_mr:      form.fd_blower_mr,
            ifbd_dp:           form.ifbd_dp,
            ifbd_mr:           form.ifbd_mr,
            fbd_pct_dp:        form.fbd_pct_dp,
            fbd_pct_mr:        form.fbd_pct_mr,
            // Production summary
            fine_powder_bags:       form.fine_powder_bags,
            fine_powder_qty:        form.fine_powder_qty,
            fine_powder:            form.fine_powder,
            crust_papadi_bags:      form.crust_papadi_bags,
            crust_papadi_qty:       form.crust_papadi_qty,
            crust_papadi:           form.crust_papadi,
            startup_bags:           form.startup_bags,
            startup_qty:            form.startup_qty,
            startup:                form.startup,
            packed_production_bags: form.packed_production_bags,
            packed_production_qty:  form.packed_production_qty,
            packed_production:      form.packed_production,
            ...AUTO_PROD_KEYS.reduce((acc, k) => ({
              ...acc,
              [`${k}_bags`]: form[`${k}_bags`],
              [`${k}_qty`]:  form[`${k}_qty`],
              [k]:           form[k],
            }), {}),
            total_production:  computeTotalProduction(form),
            kg_per_hr_total:   logTotals.kg,
            bags_per_hr_total:    logTotals.bags25,
            bags_per_hr_50_total: logTotals.bags50Any,
            bags_50_wt_total:     logTotals.bags50,
            bags_1000_wt_total:   logTotals.bags1000,
            // Calibration
            calibration_due:   form.calibration_due,
            cal_inlet_temp:    form.cal_inlet_temp,
            cal_inlet_sensor:  form.cal_inlet_sensor,
            cal_outlet_temp:   form.cal_outlet_temp,
            cal_outlet_sensor: form.cal_outlet_sensor,
            cal_ifbd_temp:     form.cal_ifbd_temp,
            cal_ifbd_sensor:   form.cal_ifbd_sensor,
            cal_fbd_temp:      form.cal_fbd_temp,
            cal_fbd_sensor:    form.cal_fbd_sensor,
            cal_chamber_temp:   form.cal_chamber_temp,
            cal_chamber_sensor: form.cal_chamber_sensor,
            // Repacking details
            repacking_details:  repackingDetails.length > 0 ? repackingDetails : null,
          },
        }).catch(() => { /* non-fatal — email failure never blocks the save */ })
      }

      // Stop live-sharing the just-submitted hours to the OPERATOR forms,
      // WITHOUT removing them from Production → Activity (which must keep
      // showing them for its 36h window). We therefore do NOT delete the
      // shared rows — deleting would also wipe the Activity view. Instead we
      // mark every draft row for this (dryer_type, log_date) as FINALIZED by
      // setting a flag inside its existing `values` JSONB. mergeRemoteHours
      // skips finalized rows, so no operator (this one or another, now or after
      // a reload/logout) re-pulls the submitted data into a blank form — while
      // Production → Activity, which ignores the flag and only filters on the
      // 36h last_saved_at window, keeps displaying them unchanged.
      //
      // This is a plain UPDATE of `values` (covered by the existing update RLS
      // policy from migration 018) — NO schema change and NO new policy needed.
      // We do NOT touch last_saved_at, so Activity's 36h countdown is unaffected.
      // Fresh data entered afterwards creates new, unflagged rows and
      // live-shares again as before. Failures here are non-fatal to the
      // already-saved permanent log.
      const clearedDate = form.date
      if (supabaseReady && supabase && clearedDate) {
        try {
          const { data: draftRows } = await supabase
            .from('dryer_hourly_draft')
            .select('id, values')
            .eq('dryer_type', dryerType)
            .eq('log_date', clearedDate)
          if (Array.isArray(draftRows)) {
            await Promise.all(
              draftRows.map(r =>
                supabase
                  .from('dryer_hourly_draft')
                  .update({ values: { ...(r.values || {}), __finalized: true } })
                  .eq('id', r.id)
              )
            )
          }
        } catch {
          // Transient/permission failure — the permanent log is already saved.
          // At worst the operator form re-pulls once; the data is not lost.
        }
      }

      // Reset EVERYTHING after a successful Save Log Sheet: clear the
      // localStorage draft and reset the form to a blank emptyForm (all hourly
      // rows, blower/footer/calibration fields, date and shift). Also clear the
      // per-hour save/error state and release the cross-device load guard so a
      // later re-selection of the same date can reload fresh from the server.
      onClearDraft()
      setRowSaving({})
      setRowErrors({})
      loadedKeyRef.current = null
    }
  }

  /*
   * IMPORTANT:
   *
   * These are normal render functions, NOT React components.
   *
   * The old code had:
   *
   * const NC = (...) => (...)
   *
   * inside DryerForm.
   *
   * Because NC was recreated on every render, React could
   * remount the input after every keystroke and the cursor
   * would disappear.
   *
   * These functions return the input directly and therefore
   * preserve focus while typing.
   */


  // Per-field edit history (A7/A8). Under a field whose __hist[field] has
  // length >= 2 (edited at least once), show a muted latest-edit timestamp (IST)
  // and the previous values newest-first as muted history (collapsible). Fields
  // never edited (no __hist or length 1) render nothing extra.
  const renderFieldHistory = (field, ri) => {
    const r = safeForm.rows[ri] || {}
    const hist = (r.__hist && typeof r.__hist === 'object' && !Array.isArray(r.__hist)) ? r.__hist : {}
    const arr = Array.isArray(hist[field]) ? hist[field] : []
    // Only a field that was actually EDITED (an original entry + at least one
    // later change → length >= 2) shows anything. Never-edited fields render
    // nothing (bug: no timestamp under untouched fields).
    if (arr.length < 2) return null
    const latestIso = latestFieldEditIso(hist, field)
    const latest = fmtIstTs(latestIso)
    // Previous values newest-first = every entry except the current (last) one.
    const previous = arr.slice(0, arr.length - 1).reverse()
    // maintenance history entries store the whole {shifter_screen, atomizer_water}
    // object; render the selected option labels instead of [object Object].
    const fmtVal = (v) => {
      if (field === 'maintenance') {
        const m = (v && typeof v === 'object') ? v : {}
        const picks = MAINTENANCE_OPTIONS.filter(o => m[o.key]).map(o => o.label)
        return picks.length ? picks.join(', ') : '(none)'
      }
      return (v !== undefined && v !== null && v !== '') ? String(v) : '—'
    }
    // Show, directly under the current value (which is the normal input above):
    //   • the latest edit timestamp (muted), and
    //   • each previous value in a LIGHT/muted style with its own timestamp —
    // all inline and always visible (no click-to-expand), as requested.
    return (
      <div className="dr-field-hist">
        {latest && <span className="dr-field-hist-latest">{latest}</span>}
        {previous.map((e, k) => (
          <span key={k} className="dr-field-hist-prev">
            Previous: {fmtVal(e && e.v)}
            {' '}
            <span className="dr-field-hist-ts">{fmtIstTs(e && e.ts)}</span>
          </span>
        ))}
      </div>
    )
  }

  // A saved hourly row is LOCKED (read-only) unless it is in edit mode. A row
  // that was never saved stays freely editable (the normal new-entry flow). So
  // the operator can only change a saved row's values AFTER clicking Edit —
  // never by typing directly into a saved cell (bug 1).
  const isCellLocked = (ri) => {
    const r = safeForm.rows[ri] || {}
    return !!r.saved && !rowEditing[ri]
  }

  // True when this field has edit history to show under it (edited at least
  // once). Used to tag the cell so CSS can vertically CENTER the value + its
  // history block as one group — matching the vertical centering of plain
  // (unedited) cells, instead of the value riding at the top.
  const cellHasHistory = (field, ri) => {
    const r = safeForm.rows[ri] || {}
    const hist = (r.__hist && typeof r.__hist === 'object' && !Array.isArray(r.__hist)) ? r.__hist : {}
    return Array.isArray(hist[field]) && hist[field].length >= 2
  }

  const renderNC = (field, ri) => {

    const isTemperature =
      field === 'temp_inlet' ||
      field === 'temp_outlet' ||
      field === 'temp_actual' ||
      field === 'temp_fbd1' ||
      field === 'temp_fbd2' ||
      field === 'temp_chamber'

    const locked = isCellLocked(ri)
    const hasHist = cellHasHistory(field, ri)

    // A different RANGE_FIELDS cell in this row has an unacknowledged warning
    // → this cell is range-blocked (read-only) until operator acts.
    const thisWarn   = rowWarnings[ri]?.[field]
    const anyWarnRow = Object.entries(rowWarnings[ri] || {}).some(([f, w]) => w && f !== field)
    const rangeBlocked = !rowProceeded[ri] && !thisWarn && anyWarnRow

    return (
      <td
        key={`${field}-${ri}`}
        style={{ position: 'relative' }}
        className={
          (isTemperature ? 'dr-temp-cell' : '') +
          (hasHist ? ' dr-cell-has-hist' : '') +
          (rangeBlocked ? ' dr-cell-range-blocked' : '') +
          (rowProceeded[ri] && thisWarn ? ' dr-cell-proceeded' : '')
        }
      >

        {/* When proceeded + warning AND not in edit mode: show underlined span.
            In edit mode always show the normal editable input. */}
        {rowProceeded[ri] && thisWarn && !rowEditing[ri] ? (
          <>
            <input
              type="text"
              inputMode="text"
              pattern="-?[0-9]*\.?[0-9]*"
              className={
                (isTemperature ? 'dr-cell-input dr-temp-input' : 'dr-cell-input') +
                ' dr-cell-proceeded-hidden'
              }
              readOnly
              value={safeForm.rows[ri][field]}
              onChange={() => {}}
              tabIndex={-1}
            />
            <span
              className="dr-cell-proceeded-label"
              onClick={e => {
                e.stopPropagation()
                if (!locked) {
                  // Not saved — revert straight to editable input
                  setRowProceeded(prev => {
                    const next = { ...prev }; delete next[ri]; return next
                  })
                } else {
                  // Saved/locked — toggle reason tooltip
                  const key = `${ri}_${field}`
                  setProceededTooltip(prev =>
                    prev[key] ? {} : { [key]: true }
                  )
                }
              }}
            >
              {safeForm.rows[ri][field] || '—'}
              {/* Reason — inside label for CSS hover; positioned strictly above */}
              <span
                className={
                  'dr-proceeded-reason' +
                  (proceededTooltip[`${ri}_${field}`] ? ' dr-proceeded-reason-visible' : '')
                }
              >
                {thisWarn === 'high'
                  ? '⚠ Value is greater than the limit'
                  : '⚠ Value is smaller than the limit'}
              </span>
            </span>
          </>
        ) : (
          <input
            type="text"
            inputMode="text"
            pattern="-?[0-9]*\.?[0-9]*"
            className={
              (isTemperature
                ? 'dr-cell-input dr-temp-input'
                : 'dr-cell-input') +
              (locked || rangeBlocked ? ' dr-cell-locked' : '')
            }
            placeholder="—"
            readOnly={locked || rangeBlocked || field === 'kg_per_hr'}
            tabIndex={field === 'kg_per_hr' ? -1 : undefined}
            title={field === 'kg_per_hr'
              ? 'Auto-calculated: (Bags/Hr(25) × Bag Size(25)) + (Bags/Hr(50/1000) × Bag Size(50/1000))'
              : undefined}
            style={field === 'kg_per_hr' ? { background: '#f5f0ea' } : undefined}
            value={safeForm.rows[ri][field]}
            onChange={e => {
              // Kg./Hour Production is calculated from the bag columns
              if (locked || rangeBlocked || field === 'kg_per_hr') return
              setRow(ri, field, e.target.value)
            }}
          />
        )}

        {/* Range caution — only for the 11 tracked fields, hidden once proceeded */}
        {RANGE_FIELDS.has(field) && (() => {
          const warn = rowWarnings[ri]?.[field]
          if (!warn || rowProceeded[ri]) return null
          return (
            <div className="dr-range-warn">
              <span className="dr-range-warn-msg">
                {warn === 'high'
                  ? '⚠ Value is greater than the limit'
                  : '⚠ Value is smaller than the limit'}
              </span>
              <div className="dr-range-warn-btns">
                <button
                  type="button"
                  className="dr-range-btn dr-range-btn-proceed"
                  onClick={() => {
                    setRowProceeded(prev => ({ ...prev, [ri]: true }))
                  }}
                >
                  Proceed Anyway
                </button>
              </div>
            </div>
          )
        })()}

        {renderFieldHistory(field, ri)}

      </td>
    )
  }


  const renderTC = (field, ri) => {
    const locked = isCellLocked(ri)
    const hasHist = cellHasHistory(field, ri)

    const thisWarn   = rowWarnings[ri]?.[field]
    const anyWarnRow = Object.entries(rowWarnings[ri] || {}).some(([f, w]) => w && f !== field)
    const rangeBlocked = !rowProceeded[ri] && !thisWarn && anyWarnRow

    return (
    <td key={`${field}-${ri}`}
        style={{ position: 'relative' }}
        className={
          (hasHist ? 'dr-cell-has-hist' : '') +
          (rangeBlocked ? ' dr-cell-range-blocked' : '') +
          (rowProceeded[ri] && thisWarn ? ' dr-cell-proceeded' : '')
        }
    >

      {/* When proceeded + warning AND not in edit mode: show underlined span.
          In edit mode always show the normal editable input. */}
      {rowProceeded[ri] && thisWarn && !rowEditing[ri] ? (
        <>
          <input
            type="text"
            className={'dr-cell-input dr-cell-proceeded-hidden'}
            readOnly
            value={safeForm.rows[ri][field]}
            onChange={() => {}}
            tabIndex={-1}
          />
          <span
            className="dr-cell-proceeded-label"
            onClick={e => {
              e.stopPropagation()
              if (!locked) {
                // Not saved — revert straight to editable input
                setRowProceeded(prev => {
                  const next = { ...prev }; delete next[ri]; return next
                })
              } else {
                // Saved/locked — toggle reason tooltip
                const key = `${ri}_${field}`
                setProceededTooltip(prev =>
                  prev[key] ? {} : { [key]: true }
                )
              }
            }}
          >
            {safeForm.rows[ri][field] || '—'}
            {/* Reason — inside label for CSS hover; positioned strictly above */}
            <span
              className={
                'dr-proceeded-reason' +
                (proceededTooltip[`${ri}_${field}`] ? ' dr-proceeded-reason-visible' : '')
              }
            >
              {thisWarn === 'high'
                ? '⚠ Value is greater than the limit'
                : '⚠ Value is smaller than the limit'}
            </span>
          </span>
        </>
      ) : (
        <input
          type="text"
          className={
            'dr-cell-input' +
            (locked || rangeBlocked ? ' dr-cell-locked' : '')
          }
          placeholder="—"
          readOnly={locked || rangeBlocked}
          value={safeForm.rows[ri][field]}
          onChange={e => {
            if (locked || rangeBlocked) return
            setRow(ri, field, e.target.value)
          }}
        />
      )}

      {/* Range caution for id_frequency — hidden once proceeded */}
      {RANGE_FIELDS.has(field) && (() => {
        const warn = rowWarnings[ri]?.[field]
        if (!warn || rowProceeded[ri]) return null
        return (
          <div className="dr-range-warn">
            <span className="dr-range-warn-msg">
              {warn === 'high'
                ? '⚠ Value is greater than the limit'
                : '⚠ Value is smaller than the limit'}
            </span>
            <div className="dr-range-warn-btns">
              <button
                type="button"
                className="dr-range-btn dr-range-btn-proceed"
                onClick={() => setRowProceeded(prev => ({ ...prev, [ri]: true }))}
              >
                Proceed Anyway
              </button>
            </div>
          </div>
        )
      })()}

      {renderFieldHistory(field, ri)}

    </td>
    )
  }


  return (
    <div className="dr-form-wrapper">

      {/* ── Title ── */}

      <div className="dr-title-bar">

        {onBack && (
          <button type="button" className="dr-back-btn" onClick={onBack}>
            ← Back / वापस
          </button>
        )}

        <div className="dr-title-main">

          {label}

          {' — LOG SHEET / '}

          <span className="dr-title-hi">
            {labelHi} — लॉग शीट
          </span>

        </div>

      </div>


      <form onSubmit={handleSubmit}>

        {/* ── Meta ── */}

        <div className="dr-meta-bar">

          <div className="dr-meta-field">

            <label className="dr-label">

              Date /{' '}

              <span className="dr-label-hi">
                तारीख
              </span>

            </label>

            <input
              type="date"
              className="dr-input"
              value={form.date}
              onChange={e =>
                set(
                  'date',
                  e.target.value
                )
              }
            />

          </div>


          {/* Shift — READ-ONLY, auto-derived from the hour the operator is
              currently filling (08:00–19:00 = Day, 20:00–07:00 = Night). There
              is no manual selection; it simply reflects the active row's shift.
              Each hourly row is still saved under its own hour's shift. */}
          <div className="dr-meta-field">

            <label className="dr-label">

              Shift /{' '}

              <span className="dr-label-hi">
                पाली
              </span>

            </label>

            <div className="dr-input dr-shift-auto" aria-readonly="true">
              {lastActiveHour
                ? (shiftForHour(lastActiveHour) === 'Day'
                    ? 'Day / दिन'
                    : 'Night / रात')
                : '— Auto / स्वतः —'}
            </div>

          </div>

        </div>


        {/* ═══════════════════════════════════════
            LOG TABLE
            ═══════════════════════════════════════ */}

        <div className="dr-table-section">

          <div className="dr-table-scroll">

            <table className="dr-table">

              {/* ==================================================
                  FIXED COLUMN STRUCTURE
                  ================================================== */}

              <colgroup>

                {/* Time */}

                <col
                  className="dr-col-time"
                />


                {/* Temperature group 1 */}

                <col
                  className="dr-col-temp"
                />

                <col
                  className="dr-col-temp"
                />

                <col
                  className="dr-col-temp"
                />


                {/* Temperature group 2 */}

                <col
                  className="dr-col-temp"
                />

                <col
                  className="dr-col-temp"
                />

                <col
                  className="dr-col-temp"
                />


                {/* Other columns: atomizer, feed_fc, C.Pressure, pressure, pt_temp */}

                <col
                  className="dr-col-normal"
                />

                <col
                  className="dr-col-normal"
                />

                {/* C.Pressure */}
                <col
                  className="dr-col-normal"
                />

                <col
                  className="dr-col-normal"
                />

                <col
                  className="dr-col-normal"
                />

                <col
                  className="dr-col-text"
                />

                <col
                  className="dr-col-normal"
                />

                <col
                  className="dr-col-normal"
                />

                <col
                  className="dr-col-normal"
                />

                <col
                  className="dr-col-text"
                />

                <col
                  className="dr-col-text"
                />

                <col
                  className="dr-col-remarks"
                />

                {/* Operator Name (read-only; who pressed Save for this hour) */}
                <col
                  className="dr-col-text"
                />

                {/* Maintenance (two selectable options with their own times) */}
                <col
                  className="dr-col-maint"
                />

                <col
                  className="dr-col-timestamp"
                />

                <col
                  className="dr-col-save"
                />

              </colgroup>


              <thead>

                {/* ── Header row 1 ── */}

                <tr className="dr-thead-r1">

                  <th
                    className="dr-th-time"
                    rowSpan={2}
                  >

                    Time

                    <br />

                    <span className="dr-hi">
                      समय
                    </span>

                  </th>


                  {/* FIRST TEMPERATURE GROUP */}

                  <th
                    className="dr-temperature-group"
                    colSpan={3}
                  >

                    Temperature Deg. Cent.

                    <br />

                    <span className="dr-hi">
                      तापमान (°C)
                    </span>

                  </th>


                  {/* SECOND TEMPERATURE GROUP */}

                  <th
                    className="dr-temperature-group"
                    colSpan={3}
                  >

                    Temperature Deg. Cent.

                    <br />

                    <span className="dr-hi">
                      तापमान (°C)
                    </span>

                  </th>


                  <th rowSpan={2}>

                    Atomizer Freq.

                    <br />

                    <span className="dr-hi">
                      एटमाइज़र फ्रीक्वेंसी
                    </span>

                  </th>


                  <th rowSpan={2}>

                    Feed F.C.

                    <br />

                    <span className="dr-hi">
                      फीड एफ.सी.
                    </span>

                  </th>


                  <th rowSpan={2}>

                    C.Pressure

                    <br />

                    <span className="dr-hi">
                      सी. दबाव
                    </span>

                  </th>


                  <th rowSpan={2}>

                    Feed Pressure

                    <br />

                    <span className="dr-hi">
                      फीड दबाव
                    </span>

                  </th>


                  <th rowSpan={2}>

                    Pt. Temp

                    <br />

                    <span className="dr-hi">
                      पीटी. तापमान
                    </span>

                  </th>


                  <th rowSpan={2}>

                    Batch No.

                    <br />

                    <span className="dr-hi">
                      बैच नं.
                    </span>

                  </th>


                  <th rowSpan={2}>

                    No. of Bag Per Hours(25)

                    <br />

                    <span className="dr-hi">
                      बैग प्रति घंटा (25)
                    </span>

                  </th>


                  <th rowSpan={2}>

                    Bag Size By Wt.(25)

                    <br />

                    <span className="dr-hi">
                      बैग का वजन (25)
                    </span>

                  </th>


                  <th rowSpan={2}>

                    No. of Bag Per Hours(50/1000)

                    <br />

                    <span className="dr-hi">
                      बैग प्रति घंटा (50/1000)
                    </span>

                  </th>


                  <th rowSpan={2}>

                    Bag Size By Wt(50/1000)

                    <br />

                    <span className="dr-hi">
                      बैग का वजन (50/1000)
                    </span>

                  </th>


                  <th rowSpan={2}>

                    Kg./Hour Production

                    <br />

                    <span className="dr-hi">
                      किग्रा/घंटा
                    </span>

                  </th>


                  <th rowSpan={2}>

                    Colour/Normal/OMRI

                    <br />

                    <span className="dr-hi">
                      रंग/सामान्य
                    </span>

                  </th>


                  <th rowSpan={2}>

                    I.D. Frequency

                    <br />

                    <span className="dr-hi">
                      आईडी फ्रीक्वेंसी
                    </span>

                  </th>


                  <th rowSpan={2}>

                    Remarks

                    <br />

                    <span className="dr-hi">
                      टिप्पणी
                    </span>

                  </th>


                  <th rowSpan={2}>

                    Operator Name

                    <br />

                    <span className="dr-hi">
                      ऑपरेटर का नाम
                    </span>

                  </th>


                  <th rowSpan={2}>

                    Maintenance

                    <br />

                    <span className="dr-hi">
                      रखरखाव
                    </span>

                  </th>


                  <th rowSpan={2}>

                    Timestamp

                    <br />

                    <span className="dr-hi">
                      समय टिकट
                    </span>

                  </th>


                  <th rowSpan={2}>

                    Save

                    <br />

                    <span className="dr-hi">
                      सहेजें
                    </span>

                  </th>

                </tr>


                {/* ── Header row 2 ── */}

                <tr className="dr-thead-r2">

                  <th className="dr-temp-subheader">

                    Inlet

                    <br />

                    <span className="dr-hi">
                      इनलेट
                    </span>

                  </th>


                  <th className="dr-temp-subheader">

                    Outlet

                    <br />

                    <span className="dr-hi">
                      आउटलेट
                    </span>

                  </th>


                  <th className="dr-temp-subheader">

                    Actual

                    <br />

                    <span className="dr-hi">
                      वास्तविक
                    </span>

                  </th>


                  <th className="dr-temp-subheader">
                    IFBD
                  </th>


                  <th className="dr-temp-subheader">
                    FBD
                  </th>


                  <th className="dr-temp-subheader">

                    Chamber

                    <br />

                    <span className="dr-hi">
                      चैम्बर
                    </span>

                  </th>

                </tr>

              </thead>


              <tbody>

                {TIME_SLOTS.map((slot, i) => (

                  <tr
                    key={slot}
                    className={`
                      ${i % 2 === 0
                        ? ''
                        : 'dr-tr-alt'
                      }
                      ${
                        safeForm.rows[i].saved
                          ? 'dr-row-saved'
                          : ''
                      }
                    `}
                  >

                    {/* Time */}

                    <td className="dr-td-time">
                      {slot}
                    </td>


                    {/* ==================================================
                        TEMPERATURE COLUMNS
                        ================================================== */}

                    {renderNC(
                      'temp_inlet',
                      i
                    )}

                    {renderNC(
                      'temp_outlet',
                      i
                    )}

                    {renderNC(
                      'temp_actual',
                      i
                    )}

                    {renderNC(
                      'temp_fbd1',
                      i
                    )}

                    {renderNC(
                      'temp_fbd2',
                      i
                    )}

                    {renderNC(
                      'temp_chamber',
                      i
                    )}


                    {/* Other numeric fields */}

                    {renderNC(
                      'atomizer_freq',
                      i
                    )}

                    {renderNC(
                      'feed_fc',
                      i
                    )}

                    {renderNC(
                      'c_pressure',
                      i
                    )}

                    {renderNC(
                      'pressure',
                      i
                    )}

                    {renderNC(
                      'pt_temp',
                      i
                    )}


                    {/* Text fields */}

                    {renderTC(
                      'batch_no',
                      i
                    )}

                    {renderNC(
                      'bags_per_hr',
                      i
                    )}

                    {renderNC(
                      'bag_size_wt',
                      i
                    )}

                    {renderNC(
                      'bags_per_hr_50',
                      i
                    )}

                    {renderNC(
                      'bag_size_wt_50',
                      i
                    )}

                    {renderNC(
                      'kg_per_hr',
                      i
                    )}

                    {/* Colour/Normal/OMRI — per-row dropdown */}
                    <td>
                      <select
                        className="dr-cell-input"
                        value={safeForm.rows[i].colour}
                        onChange={e => setRow(i, 'colour', e.target.value)}
                      >
                        <option value="">—</option>
                        <option value="Colour">Colour</option>
                        <option value="OMRI">OMRI</option>
                        <option value="Normal">Normal</option>
                      </select>
                      {renderFieldHistory('colour', i)}
                    </td>

                    {renderTC(
                      'id_frequency',
                      i
                    )}

                    {renderTC(
                      'remarks',
                      i
                    )}


                    {/* Operator Name — read-only; the logged-in user who pressed
                        Save for this hour (set in saveRow). Shown after Remarks,
                        before Timestamp. */}
                    <td className="dr-td-operator">
                      {safeForm.rows[i].operator_name ? (
                        <span className="dr-operator-badge">
                          {safeForm.rows[i].operator_name}
                        </span>
                      ) : (
                        <span className="dr-ts-empty">—</span>
                      )}
                    </td>


                    {/* Maintenance — two independent options; selecting one stamps
                        its own time shown beside it. Both can be selected. */}
                    <td className="dr-td-maint">
                      {MAINTENANCE_OPTIONS.map(opt => {
                        const iso = (safeForm.rows[i].maintenance || {})[opt.key] || ''
                        const selected = !!iso
                        return (
                          <label key={opt.key} className="dr-maint-opt">
                            <input
                              type="checkbox"
                              checked={selected}
                              disabled={isCellLocked(i)}
                              onChange={() => {
                                if (isCellLocked(i)) return
                                toggleMaintenance(i, opt.key)
                              }}
                            />
                            <span className="dr-maint-label">{opt.label}</span>
                            {selected && (() => {
                              // Guard against a stored value that is not a valid
                              // ISO date (older drafts / corrupt state): an
                              // Invalid Date would otherwise render "Invalid
                              // Date" or throw in some engines.
                              const d = new Date(iso)
                              const label = isNaN(d.getTime())
                                ? ''
                                : d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true })
                              return label ? <span className="dr-maint-time">{label}</span> : null
                            })()}
                          </label>
                        )
                      })}
                      {renderFieldHistory('maintenance', i)}
                    </td>


                    {/* Timestamp — a trail built from the row-level __events
                        (Original / Edited …, IST), falling back to the legacy
                        single timestamp string for pre-feature rows (A6). */}

                    <td className="dr-td-ts">

                      {(() => {
                        const trail = buildEventsTrail(
                          safeForm.rows[i].__events,
                          safeForm.rows[i].timestamp
                        )
                        return trail ? (
                          <span className="dr-ts-badge">{trail}</span>
                        ) : (
                          <span className="dr-ts-empty">—</span>
                        )
                      })()}

                    </td>


                    {/* Save / Edit — Save Changes + Cancel while editing (A1–A5).
                        Edit is offered only on a saved, non-finalized row. */}

                    <td className="dr-td-save">

                      {rowEditing[i] ? (
                        <div className="dr-row-edit-controls">
                          <button
                            type="button"
                            className="dr-row-save-btn"
                            disabled={!!rowSaving[i]}
                            title="Save changes to this hour"
                            onClick={() => saveRowChanges(i)}
                          >
                            {rowSaving[i] ? '…' : 'Save Changes'}
                          </button>
                          <button
                            type="button"
                            className="dr-row-cancel-btn"
                            disabled={!!rowSaving[i]}
                            title="Discard changes"
                            onClick={() => cancelEdit(i)}
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div className="dr-row-edit-controls">
                          <button
                            type="button"
                            className="dr-row-save-btn"
                            disabled={!!rowSaving[i]}
                            title={safeForm.rows[i].saved ? 'Saved — click to re-save this hour' : 'Save this hour'}
                            onClick={() => saveRow(i)}
                          >
                            {rowSaving[i] ? '…' : safeForm.rows[i].saved ? '✓' : '💾'}
                          </button>
                          {safeForm.rows[i].saved && !safeForm.rows[i].__finalized && (
                            <button
                              type="button"
                              className="dr-row-edit-btn"
                              disabled={!!rowSaving[i]}
                              title="Edit this saved hour"
                              onClick={() => startEdit(i)}
                            >
                              ✎
                            </button>
                          )}
                        </div>
                      )}

                      {rowErrors[i] && (
                        <div className="dr-row-save-err" title={rowErrors[i]}>
                          {rowErrors[i]}
                        </div>
                      )}

                    </td>

                  </tr>

                ))}

              </tbody>

              {/* Totals row (all 24 hours): bag counts under the two "No. of Bag
                  Per Hours" columns and Kg./Hour Production under its column.
                  13 columns before the bags (Time … Batch No.), 7 after Kg./Hour
                  (Colour … Save). */}
              <tfoot>
                <tr className="dr-kg-total-row">
                  <TotalsLeadCell colSpan={13} />
                  {/* each total spans its column + the empty column beside it */}
                  <Bags25TotalCell totals={bagTotals} />
                  <Bags5010TotalCell totals={bagTotals} />
                  <KgTotalCell value={kgTotal} />
                  <td colSpan={6} />
                </tr>
              </tfoot>

            </table>

          </div>

        </div>


        {/* ══ BLOWER BAR ══ */}

        <div className="dr-blower-bar">

          {BLOWERS.map(b => (

            <div
              key={b.label}
              className="dr-blower-card"
            >

              <div className="dr-blower-title">

                {b.label}

                <br />

                <span className="dr-blower-hi">
                  {b.labelHi}
                </span>

              </div>


              <div className="dr-blower-row">

                <span className="dr-blower-sub">
                  DP
                </span>

                <input
                  type="text"
                  inputMode="text"
                  pattern="-?[0-9]*\.?[0-9]*"
                  className="dr-input dr-input-sm"
                  placeholder="—"
                  value={form[b.dp]}
                  onChange={e => set(b.dp, e.target.value)}
                />

              </div>


              <div className="dr-blower-row">

                <span className="dr-blower-sub">
                  MR
                </span>

                <input
                  type="text"
                  inputMode="text"
                  pattern="-?[0-9]*\.?[0-9]*"
                  className="dr-input dr-input-sm"
                  placeholder="—"
                  value={form[b.mr]}
                  onChange={e => set(b.mr, e.target.value)}
                />

              </div>

            </div>

          ))}

        </div>


        {/* ══ FOOTER ══ */}

        <div className="dr-footer-bar">

          {/* Batch No. footer field removed per request — the per-hour Batch
              No. column in the hourly log table above is kept. */}


          {/* Calibration */}

          <div className="dr-footer-field dr-footer-cal">

            <label className="dr-label">

              Calibration Due Date /{' '}

              <span className="dr-label-hi">
                कैलिब्रेशन तारीख
              </span>

            </label>

            <input
              type="date"
              className="dr-input"
              style={{
                marginBottom: '8px',
              }}
              value={form.calibration_due}
              onChange={e =>
                set(
                  'calibration_due',
                  e.target.value
                )
              }
            />


            <details className="dr-cal-details">

              <summary className="dr-cal-summary">

                Sensor Calibration Values /{' '}

                <span
                  style={{
                    fontWeight: '400',
                    fontSize: '11px',
                  }}
                >
                  सेंसर कैलिब्रेशन मान
                </span>

              </summary>


              <table className="dr-cal-table">

                <thead>

                  <tr>

                    <th></th>

                    <th>

                      Temperature /{' '}

                      <span className="dr-hi">
                        तापमान
                      </span>

                    </th>

                    <th>

                      Sensor Value /{' '}

                      <span className="dr-hi">
                        सेंसर मान
                      </span>

                    </th>

                  </tr>

                </thead>


                <tbody>

                  {CAL_SENSORS.map(s => (

                    <tr key={s.key}>

                      <td className="dr-cal-label">

                        {s.label}

                        <br />

                        <span className="dr-hi">
                          {s.labelHi}
                        </span>

                      </td>


                      <td>

                        {/* Temperature - NUMERIC ONLY */}

                        <input
                          type="text"
                          inputMode="text"
                          className="dr-input dr-cal-input"
                          placeholder="—"
                          value={
                            form[
                              `cal_${s.key}_temp`
                            ]
                          }
                          onChange={e => {
                            const value = e.target.value

                            // Allow numbers, one decimal point, and an optional
                            // leading minus sign (negative values permitted).
                            if (/^-?\d*\.?\d*$/.test(value)) {
                              set(
                                `cal_${s.key}_temp`,
                                value
                              )
                            }
                          }}
                        />

                      </td>


                      <td>

                        {/* Sensor Value - NUMERIC ONLY */}

                        <input
                          type="text"
                          inputMode="text"
                          className="dr-input dr-cal-input"
                          placeholder="—"
                          value={
                            form[
                              `cal_${s.key}_sensor`
                            ]
                          }
                          onChange={e => {
                            const value = e.target.value

                            // Allow numbers, one decimal point, and an optional
                            // leading minus sign (negative values permitted).
                            if (/^-?\d*\.?\d*$/.test(value)) {
                              set(
                                `cal_${s.key}_sensor`,
                                value
                              )
                            }
                          }}
                        />

                      </td>

                    </tr>

                  ))}

                </tbody>

              </table>

            </details>

          </div>


          {/* Total Production of the Day — each part is No. of Bags × Quantity
              (kg per bag) = Total (kg); the day's total is the sum of the four
              part totals. The part totals are computed (read-only). */}
          <div className="dr-footer-field dr-footer-total">

            <label className="dr-label">
              Total Production of the Day (kg) /{' '}
              <span className="dr-label-hi">
                दिन का कुल उत्पादन
              </span>
            </label>

            <div className="dr-prod-grid">

              <div className="dr-prod-head">
                <span className="dr-prod-head-name" />
                <span className="dr-prod-head-cell">No. of Bags</span>
                <span className="dr-prod-head-cell">Quantity (kg)</span>
                <span className="dr-prod-head-cell">Total (kg)</span>
              </div>

              {PROD_PARTS.map(part => (
                <div className="dr-prod-row" key={part.key}>
                  <span className="dr-prod-name">{part.label}</span>
                  {/* Per-row captions — shown on phones only (the heading row is hidden there) */}
                  <span className="dr-prod-cap" aria-hidden="true">No. of Bags</span>
                  <span className="dr-prod-cap" aria-hidden="true">Quantity (kg)</span>
                  <span className="dr-prod-cap" aria-hidden="true">Total (kg)</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    pattern="[0-9]*\.?[0-9]*"
                    className="dr-prod-input"
                    placeholder="0"
                    aria-label={`${part.label} — No. of Bags`}
                    value={form[`${part.key}_bags`] ?? ''}
                    title={part.auto ? 'Auto-filled from hourly log — editable' : undefined}
                    onChange={e => setProd(part.key, 'bags', e.target.value)}
                  />
                  <input
                    type="text"
                    inputMode="decimal"
                    pattern="[0-9]*\.?[0-9]*"
                    className="dr-prod-input"
                    placeholder="0"
                    aria-label={`${part.label} — Quantity (kg)`}
                    value={form[`${part.key}_qty`] ?? ''}
                    title={part.auto
                      ? (autoProd[part.key]?.mixed
                        ? 'More than one bag size was used in these hours — please check the quantity'
                        : 'Auto-filled bag size from the hourly log — you can change it')
                      : undefined}
                    style={part.auto && autoProd[part.key]?.mixed && !form[`${part.key}_qty_manual`]
                      ? { borderColor: '#d9822b' } : undefined}
                    onChange={e => setProd(part.key, 'qty', e.target.value)}
                  />
                  <input
                    type="text"
                    className="dr-prod-input dr-prod-total"
                    placeholder="0"
                    readOnly
                    tabIndex={-1}
                    aria-label={`${part.label} — Total (kg)`}
                    title="Auto-calculated: No. of Bags × Quantity"
                    value={form[part.key] ?? ''}
                  />
                </div>
              ))}

            </div>

            <div className="dr-prod-sum">
              <span className="dr-prod-sum-label">
                Total Production of the Day (kg)
              </span>
              <span className="dr-total-result-value">
                {(computeTotalProduction(form) ?? 0).toFixed(2)}
              </span>
            </div>

          </div>

          {/* ── REPACKING DETAILS ── */}
          <div className="dr-repacking-details-section">

            <label className="dr-label">
              Repacking Details /{' '}
              <span className="dr-label-hi">
                पुनः पैकिंग विवरण
              </span>
            </label>

            {/* Desktop Table */}
            <div className="dr-repacking-desktop">
              <table className="dr-repacking-details-table">
                <colgroup>
                  <col style={{width: '12.5%'}} />
                  <col style={{width: '12.5%'}} />
                  <col style={{width: '12.5%'}} />
                  <col style={{width: '12.5%'}} />
                  <col style={{width: '12.5%'}} />
                  <col style={{width: '12.5%'}} />
                  <col style={{width: '12.5%'}} />
                  <col style={{width: '12.5%'}} />
                </colgroup>
                <thead>
                  <tr>
                    <th colSpan="4" className="dr-repacking-header-group">OLD BAG (FROM)</th>
                    <th colSpan="4" className="dr-repacking-header-group">NEW BAG (TO)</th>
                  </tr>
                  <tr>
                    <th>Old Material</th>
                    <th>No. of Bags</th>
                    <th>Quantity (kg)</th>
                    <th>Total (kg)</th>
                    <th>New Material</th>
                    <th>No. of Bags</th>
                    <th>Quantity (kg)</th>
                    <th>Total (kg)</th>
                  </tr>
                </thead>
                <tbody>
                  {repackingDetails.map((row, idx) => (
                    <tr key={idx} className="dr-repacking-details-row">
                      <td>
                        <input
                          type="text"
                          className="dr-repacking-details-input"
                          placeholder="Material"
                          value={row.old_material}
                          onChange={e => updateRepackingRow(idx, 'old_material', e.target.value)}
                        />
                      </td>
                      <td>
                        <input
                          type="text"
                          className="dr-repacking-details-input"
                          placeholder="Bags"
                          value={row.old_bags}
                          onChange={e => updateRepackingRow(idx, 'old_bags', e.target.value)}
                        />
                      </td>
                      <td>
                        <input
                          type="text"
                          className="dr-repacking-details-input"
                          placeholder="kg"
                          value={row.old_qty}
                          onChange={e => updateRepackingRow(idx, 'old_qty', e.target.value)}
                        />
                      </td>
                      <td>
                        <input
                          type="text"
                          className="dr-repacking-details-input dr-repacking-details-total"
                          placeholder="Total"
                          value={row.old_total}
                          onChange={e => updateRepackingRow(idx, 'old_total', e.target.value)}
                          title="Auto-calculated: No. of Bags × Quantity. Editable."
                        />
                      </td>
                      <td>
                        <input
                          type="text"
                          className="dr-repacking-details-input"
                          placeholder="Material"
                          value={row.new_material}
                          onChange={e => updateRepackingRow(idx, 'new_material', e.target.value)}
                        />
                      </td>
                      <td>
                        <input
                          type="text"
                          className="dr-repacking-details-input"
                          placeholder="Bags"
                          value={row.new_bags}
                          onChange={e => updateRepackingRow(idx, 'new_bags', e.target.value)}
                        />
                      </td>
                      <td>
                        <input
                          type="text"
                          className="dr-repacking-details-input"
                          placeholder="kg"
                          value={row.new_qty}
                          onChange={e => updateRepackingRow(idx, 'new_qty', e.target.value)}
                        />
                      </td>
                      <td style={{display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '4px'}}>
                        <input
                          type="text"
                          className="dr-repacking-details-input dr-repacking-details-total"
                          placeholder="Total"
                          value={row.new_total}
                          onChange={e => updateRepackingRow(idx, 'new_total', e.target.value)}
                          title="Auto-calculated: No. of Bags × Quantity. Editable."
                          style={{flex: 1}}
                        />
                        <button
                          type="button"
                          className="dr-repacking-details-delete-btn"
                          onClick={() => deleteRepackingRow(idx)}
                          title="Delete this row"
                        >
                          ✕
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile Card View */}
            <div className="dr-repacking-mobile">
              {repackingDetails.map((row, idx) => (
                <div key={idx} className="dr-repacking-details-card">
                  <div className="dr-repacking-card-header">
                    <span>Entry {idx + 1}</span>
                    <button
                      type="button"
                      className="dr-repacking-card-delete-btn"
                      onClick={() => deleteRepackingRow(idx)}
                      title="Delete this entry"
                    >
                      ✕
                    </button>
                  </div>

                  <div className="dr-repacking-card-section">
                    <div className="dr-repacking-card-title">OLD BAG (FROM)</div>
                    
                    <div className="dr-repacking-card-field">
                      <label>Old Material</label>
                      <input
                        type="text"
                        className="dr-repacking-card-input"
                        placeholder="Material name"
                        value={row.old_material}
                        onChange={e => updateRepackingRow(idx, 'old_material', e.target.value)}
                      />
                    </div>

                    <div className="dr-repacking-card-field">
                      <label>Number of Old Bags</label>
                      <input
                        type="text"
                        className="dr-repacking-card-input"
                        placeholder="Number of bags"
                        value={row.old_bags}
                        onChange={e => updateRepackingRow(idx, 'old_bags', e.target.value)}
                      />
                    </div>

                    <div className="dr-repacking-card-field">
                      <label>Old Quantity (kg)</label>
                      <input
                        type="text"
                        className="dr-repacking-card-input"
                        placeholder="e.g. 25, 50, 1000"
                        value={row.old_qty}
                        onChange={e => updateRepackingRow(idx, 'old_qty', e.target.value)}
                      />
                    </div>

                    <div className="dr-repacking-card-field">
                      <label>Old Total (kg)</label>
                      <input
                        type="text"
                        className="dr-repacking-card-input dr-repacking-card-total"
                        placeholder="Auto-calculated"
                        value={row.old_total}
                        onChange={e => updateRepackingRow(idx, 'old_total', e.target.value)}
                        title="Auto-calculated: No. of Bags × Quantity. Editable."
                      />
                    </div>
                  </div>

                  <div className="dr-repacking-card-section">
                    <div className="dr-repacking-card-title">NEW BAG (TO)</div>
                    
                    <div className="dr-repacking-card-field">
                      <label>New Material</label>
                      <input
                        type="text"
                        className="dr-repacking-card-input"
                        placeholder="Material name"
                        value={row.new_material}
                        onChange={e => updateRepackingRow(idx, 'new_material', e.target.value)}
                      />
                    </div>

                    <div className="dr-repacking-card-field">
                      <label>Number of New Bags</label>
                      <input
                        type="text"
                        className="dr-repacking-card-input"
                        placeholder="Number of bags"
                        value={row.new_bags}
                        onChange={e => updateRepackingRow(idx, 'new_bags', e.target.value)}
                      />
                    </div>

                    <div className="dr-repacking-card-field">
                      <label>New Quantity (kg)</label>
                      <input
                        type="text"
                        className="dr-repacking-card-input"
                        placeholder="e.g. 25, 50, 1000"
                        value={row.new_qty}
                        onChange={e => updateRepackingRow(idx, 'new_qty', e.target.value)}
                      />
                    </div>

                    <div className="dr-repacking-card-field">
                      <label>New Total (kg)</label>
                      <input
                        type="text"
                        className="dr-repacking-card-input dr-repacking-card-total"
                        placeholder="Auto-calculated"
                        value={row.new_total}
                        onChange={e => updateRepackingRow(idx, 'new_total', e.target.value)}
                        title="Auto-calculated: No. of Bags × Quantity. Editable."
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <button
              type="button"
              className="dr-repacking-details-add-btn"
              onClick={addRepackingRow}
              title="Add a new repacking entry"
            >
              + Add Row
            </button>

          </div>


          {/* ── SEPARATOR LINE ── */}
          <div className="dr-separator-line"></div>


          {/* Incharge */}

          <div className="dr-footer-field">

            <label className="dr-label">

              Incharge /{' '}

              <span className="dr-label-hi">
                इंचार्ज
              </span>

            </label>

            <input
              className="dr-input"
              placeholder="Name / नाम"
              value={form.incharge}
              onChange={e =>
                set(
                  'incharge',
                  e.target.value
                )
              }
            />

          </div>


          {/* Operator — always the logged-in person for this section.
              When a Dryer Operator is signed in, show their name read-only
              (they cannot change it). For any other role (e.g. admin) with no
              name, fall back to the editable box so they can still fill it. */}

          <div className="dr-footer-field">

            <label className="dr-label">

              Operator /{' '}

              <span className="dr-label-hi">
                ऑपरेटर
              </span>

            </label>

            {isDryerOperator && userName ? (
              <input
                className="dr-input"
                value={userName}
                readOnly
                title="Logged-in operator / लॉग-इन ऑपरेटर"
              />
            ) : (
              <input
                className="dr-input"
                placeholder="Name / नाम"
                value={form.operator}
                onChange={e =>
                  set(
                    'operator',
                    e.target.value
                  )
                }
              />
            )}

          </div>

        </div>


        {/* ══ ACTIONS ══ */}

        <div className="dr-actions">

          {/* ── Already-saved banner — blocks re-submission ── */}
          {logAlreadySaved && (
            <div className="dr-log-saved-banner">
              <span className="dr-log-saved-icon">🔒</span>
              <div className="dr-log-saved-text">
                <strong>Log sheet already saved for this date.</strong>
                {logAlreadySaved.operator && (
                  <span> Saved by <strong>{logAlreadySaved.operator}</strong></span>
                )}
                {logAlreadySaved.created_at && (
                  <span> at {new Date(logAlreadySaved.created_at).toLocaleString('en-IN', {
                    day: '2-digit', month: 'short', year: 'numeric',
                    hour: '2-digit', minute: '2-digit', hour12: true,
                    timeZone: 'Asia/Kolkata',
                  })}</span>
                )}
                {'. '}Only one log sheet is allowed per dryer per day.
              </div>
            </div>
          )}

          {error && (
            <div className="dr-error">
              Error: {error}
            </div>
          )}

          {saved && (
            <div className="dr-success">
              ✓ Saved successfully /
              सफलतापूर्वक सहेजा गया
            </div>
          )}

          <div className="dr-save-btn-wrap">
            <button
              type="submit"
              className="dr-save-btn"
              disabled={saving || !allHoursFilled() || unsavedHours().length > 0 || !!logAlreadySaved}
              title={
                logAlreadySaved
                  ? 'Log sheet already saved for this date'
                  : !allHoursFilled()
                    ? `Fill all ${TIME_SLOTS.length} hourly rows first (${filledHourCount()}/${TIME_SLOTS.length} filled)`
                    : unsavedHours().length > 0
                      ? `Save or cancel these hours first: ${unsavedHours().join(', ')}`
                      : 'Save the full log sheet'
              }
            >
              {saving
                ? 'Saving…'
                : logAlreadySaved
                  ? '🔒 Already Saved'
                  : 'Save Log Sheet / लॉग शीट सहेजें'}
            </button>
            {!logAlreadySaved && allHoursFilled() && unsavedHours().length > 0 && (
              <div className="dr-save-hint">
                <span className="dr-save-hint-en">
                  Save or cancel these hours to enable Save Log Sheet: {unsavedHours().join(', ')}
                </span>
                <span className="dr-save-hint-hi">
                  पहले इन घंटों को सहेजें या रद्द करें
                </span>
              </div>
            )}
            {!logAlreadySaved && !allHoursFilled() && (
              <div className="dr-save-hint">
                <span className="dr-save-hint-en">
                  Fill all {TIME_SLOTS.length} hourly rows to enable Save Log Sheet
                  ({filledHourCount()}/{TIME_SLOTS.length} filled)
                </span>
                <span className="dr-save-hint-hi">
                  सभी {TIME_SLOTS.length} घंटे भरें
                </span>
              </div>
            )}
          </div>

        </div>

      </form>

      {toast && (
        <div className="dr-toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}

    </div>
  )
}


export default function DryerSection({ user }) {
  const uid = useUserId()

  // Only a user whose role is exactly "Dryer Operator" gets their name
  // auto-filled into the Operator box. Admins and other roles do not.
  const isDryerOperator = user?.role === 'Dryer Operator'

  // null → selection screen; 'new' / 'old' → that dryer's form
  const [activeTab, setActiveTab] = useState(null)

  const [formNew, setFormNew, clearFormNewDraft] =
    useDraft(`draft:${uid}:dryer:formNew`, emptyForm('new'))

  const [formOld, setFormOld, clearFormOldDraft] =
    useDraft(`draft:${uid}:dryer:formOld`, emptyForm('old'))

  const goBack = () => setActiveTab(null)


  return (

    <div className="dr-wrapper">

      {/* ── Selection screen — dryer blocks + records button ── */}
      {activeTab === null && (
        <div className="dr-select-screen">
          <div className="dr-select-heading">
            Select Dryer / <span className="dr-select-heading-hi">ड्रायर चुनें</span>
          </div>

          <button
            type="button"
            className="dr-select-block"
            onClick={() => setActiveTab('new')}
          >
            <span className="dr-select-block-text">
              <span className="dr-select-block-en">New Dryer</span>
              <span className="dr-select-block-hi">नया ड्रायर</span>
            </span>
          </button>

          <button
            type="button"
            className="dr-select-block"
            onClick={() => setActiveTab('old')}
          >
            <span className="dr-select-block-text">
              <span className="dr-select-block-en">Old Dryer</span>
              <span className="dr-select-block-hi">पुराना ड्रायर</span>
            </span>
          </button>

        </div>
      )}

      {/* ── Forms — both stay mounted so each dryer keeps its data ── */}
      <div className="dr-content">

        {/* New Dryer */}
        <div style={{ display: activeTab === 'new' ? 'block' : 'none' }}>
          <DryerForm
            dryerType="new"
            label="New Dryer"
            labelHi="नया ड्रायर"
            form={formNew}
            setForm={setFormNew}
            onClearDraft={clearFormNewDraft}
            onBack={goBack}
            userName={user?.name ?? ''}
            isDryerOperator={isDryerOperator}
          />
        </div>

        {/* Old Dryer */}
        <div style={{ display: activeTab === 'old' ? 'block' : 'none' }}>
          <DryerForm
            dryerType="old"
            label="Old Dryer"
            labelHi="पुराना ड्रायर"
            form={formOld}
            setForm={setFormOld}
            onClearDraft={clearFormOldDraft}
            onBack={goBack}
            userName={user?.name ?? ''}
            isDryerOperator={isDryerOperator}
          />
        </div>

      </div>

    </div>
  )
}