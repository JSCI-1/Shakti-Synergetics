/**
 * send-dryer-email — Supabase Edge Function
 *
 * Two modes:
 *   1. Normal call  { date, dryer_type, operator, incharge, rows, ... }
 *      → build an Excel (.xlsx) report (hourly log + blower + production + calibration)
 *      → send a short email with the .xlsx attached
 *      → on failure → write to email_queue for retry
 *   2. Retry call   { _retry: true }
 *      → pick up pending rows from email_queue, resend (up to 3 attempts)
 *
 * Required Supabase secrets:
 *   GMAIL_SERVICE_ACCOUNT_KEYS_BASE64, GMAIL_SENDER, GMAIL_TO, GMAIL_CC
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import XLSX from 'npm:xlsx-js-style@1.2.0'

// ── Constants ─────────────────────────────────────────────────────────────────

const TIME_SLOTS = [
  '08:00','09:00','10:00','11:00','12:00','13:00','14:00','15:00',
  '16:00','17:00','18:00','19:00','20:00','21:00','22:00','23:00',
  '00:00','01:00','02:00','03:00','04:00','05:00','06:00','07:00',
]

// 22-column hourly table (Time + these 21). Order matches the website table.
const HOURLY_COLS: { key: string; label: string }[] = [
  { key: 'temp_inlet',    label: 'Inlet' },
  { key: 'temp_outlet',   label: 'Outlet' },
  { key: 'temp_actual',   label: 'Actual' },
  { key: 'temp_fbd1',     label: 'IFBD' },
  { key: 'temp_fbd2',     label: 'FBD' },
  { key: 'temp_chamber',  label: 'Chamber' },
  { key: 'atomizer_freq', label: 'Atomizer Freq' },
  { key: 'feed_fc',       label: 'Feed F.C.' },
  { key: 'c_pressure',    label: 'C.Pressure' },
  { key: 'pressure',      label: 'Feed Pressure' },
  { key: 'pt_temp',       label: 'Pt. Temp' },
  { key: 'batch_no',      label: 'Batch No.' },
  { key: 'bags_per_hr',   label: 'Bags/Hr (25)' },
  { key: 'bag_size_wt',   label: 'Bag Size Wt (25)' },
  { key: 'bags_per_hr_50', label: 'Bags/Hr (50/1000)' },
  { key: 'bag_size_wt_50', label: 'Bag Size Wt (50/1000)' },
  { key: 'kg_per_hr',     label: 'Kg/Hr' },
  { key: 'colour',        label: 'Colour' },
  { key: 'id_frequency',  label: 'I.D. Frequency' },
  { key: 'remarks',       label: 'Remarks' },
  { key: 'operator_name', label: 'Operator Name' },
  // maintenance + timestamp handled specially (objects / display string)
]

const RANGE_FIELDS = new Set([
  'temp_inlet','temp_outlet','temp_actual','temp_fbd1','temp_fbd2',
  'temp_chamber','atomizer_freq','feed_fc','c_pressure','pt_temp','id_frequency',
])

const CAL_SENSORS = [
  { key: 'inlet',   label: 'Inlet'   },
  { key: 'outlet',  label: 'Outlet'  },
  { key: 'ifbd',    label: 'IFBD'    },
  { key: 'fbd',     label: 'FBD'     },
  { key: 'chamber', label: 'Chamber' },
]

const MAINT_LABELS: Record<string, string> = {
  shifter_screen: 'Shifter-Screen Cleaning',
  atomizer_water: 'Running the Atomizer on Water',
}

const MAX_RETRIES = 3

// ── Helpers ───────────────────────────────────────────────────────────────────

const env = (k: string) => (Deno.env.get(k) ?? '').trim()

const v = (val: unknown): string =>
  (val === undefined || val === null || val === '') ? '' : String(val)

function adminClient() {
  return createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'))
}

// Render the maintenance object into a readable cell.
function renderMaint(m: unknown): string {
  if (!m || typeof m !== 'object') return ''
  const obj = m as Record<string, string>
  const parts: string[] = []
  for (const key of Object.keys(MAINT_LABELS)) {
    if (obj[key]) {
      // obj[key] is an ISO timestamp; show label + HH:MM IST
      let t = ''
      try {
        t = new Date(obj[key]).toLocaleTimeString('en-IN', {
          timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true,
        })
      } catch { /* ignore */ }
      parts.push(t ? `${MAINT_LABELS[key]} - ${t}` : MAINT_LABELS[key])
    }
  }
  return parts.join(' | ')
}

// ── Build the Excel (.xlsx) report ────────────────────────────────────────────
//
// The report is first laid out as a grid of cells (same content and layout as
// the old CSV), then written as an .xlsx so every column is sized to its
// longest text, headers are styled and total rows are highlighted.

type StyleKey = 'title' | 'meta' | 'section' | 'header' | 'cell' | 'label' | 'caution' | 'total' | 'grand'
type Cell = { v: string | number; s?: StyleKey; noWidth?: boolean }

// Numeric text → number (so Excel can sum / sort it); everything else stays text.
const cell = (val: unknown, s?: StyleKey): Cell => {
  const str = v(val)
  const isNum = /^-?\d+(\.\d+)?$/.test(str.trim()) && str.trim().length < 16
  return { v: isNum ? Number(str) : str, s }
}

// ── Edit history helpers (same text the website shows) ──────────────────────
function fmtIstTs(iso: unknown): string {
  if (typeof iso !== 'string' || !iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleTimeString('en-IN', {
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true, timeZone: 'Asia/Kolkata',
  })
}
type TsEntry = { ts?: string; type?: string; v?: unknown }
const byTsOldestFirst = (arr: TsEntry[]) =>
  arr.slice().sort((a, b) => String(a?.ts ?? '').localeCompare(String(b?.ts ?? '')))

// Timestamp column: "Original: <time> / Edited: <time> / …" (website trail).
function eventsTrail(events: unknown, fallback: string): string {
  const arr = Array.isArray(events) ? events as TsEntry[] : []
  if (!arr.length) return fallback ? `Original: ${fallback}` : ''
  return byTsOldestFirst(arr).map(e => `${e?.type === 'edit' ? 'Edited' : 'Original'}: ${fmtIstTs(e?.ts)}`).join(' / ')
}

function histValue(field: string, val: unknown): string {
  if (field === 'maintenance') {
    const m = (val && typeof val === 'object') ? val as Record<string, string> : {}
    const picks = Object.keys(MAINT_LABELS).filter(k => m[k]).map(k => MAINT_LABELS[k])
    return picks.length ? picks.join(', ') : '(none)'
  }
  return v(val) === '' ? '—' : v(val)
}
// Edit history under a value, exactly like the website shows under an edited
// field: the latest edit time, then every previous value (newest first) with
// its time — one item per line in the same cell. Unedited fields: value only.
function withHistory(text: string, row: Record<string, unknown>, field: string): string {
  const hist = (row.__hist && typeof row.__hist === 'object' && !Array.isArray(row.__hist))
    ? row.__hist as Record<string, TsEntry[]> : {}
  const arr = Array.isArray(hist[field]) ? hist[field] : []
  if (arr.length < 2) return text
  const lines = [text]
  const latest = fmtIstTs(arr[arr.length - 1]?.ts)
  if (latest) lines.push(latest)
  arr.slice(0, -1).reverse().forEach(e => {
    lines.push(`Previous: ${histValue(field, e?.v)} ${fmtIstTs(e?.ts)}`.trim())
  })
  return lines.join('\n')
}
function buildGrid(payload: Record<string, unknown>): { grid: Cell[][]; merges: { s: { r: number; c: number }; e: { r: number; c: number } }[] } {
  const date       = v(payload.date)
  const dryerType  = String(payload.dryer_type ?? '')
  const dryerLabel = dryerType === 'new' ? 'New Dryer' : 'Old Dryer'
  const operator   = v(payload.operator)
  const incharge   = v(payload.incharge)
  const rows       = Array.isArray(payload.rows) ? payload.rows : []

  const width = 1 + HOURLY_COLS.length + 2      // Time + hourly cols + Maintenance, Timestamp
  const grid: Cell[][] = []
  const merges: { s: { r: number; c: number }; e: { r: number; c: number } }[] = []
  const blank = () => grid.push([])
  // Value that may run into the empty cells to its right (does not size the column).
  const free = (val: unknown): Cell => ({ v: v(val), noWidth: true })

  // ── Title + meta ──
  grid.push([{ v: 'JAISHIL SULPHUR & CHEMICAL INDUSTRIES - DRYER LOG', s: 'title', noWidth: true }])
  merges.push({ s: { r: 0, c: 0 }, e: { r: 0, c: width - 1 } })
  blank()
  grid.push([
    cell('Date', 'meta'), free(date), cell(''), cell('Dryer', 'meta'), free(dryerLabel), cell(''),
    cell('Operator', 'meta'), free(operator), cell(''), cell('Incharge', 'meta'), free(incharge),
  ])
  blank()

  // ── Hourly log table ──
  grid.push([{ v: 'HOURLY LOG TABLE', s: 'section', noWidth: true }])
  grid.push(['Time', ...HOURLY_COLS.map(c => c.label), 'Maintenance', 'Timestamp'].map(h => cell(h, 'header')))

  TIME_SLOTS.forEach((slot, idx) => {
    const row      = (rows[idx] && typeof rows[idx] === 'object') ? rows[idx] as Record<string, unknown> : {}
    const cautions = (row.__cautions && typeof row.__cautions === 'object') ? row.__cautions as Record<string, string> : {}
    const cells: Cell[] = [cell(slot, 'label')]
    HOURLY_COLS.forEach(col => {
      const val = v(row[col.key])
      const flagged = RANGE_FIELDS.has(col.key) && cautions[col.key] && val !== ''
      const shown = flagged ? `${val} (${cautions[col.key] === 'high' ? 'EXCEEDS LIMIT' : 'BELOW LIMIT'})` : val
      const full = withHistory(shown, row, col.key)
      // Edited cells are text (value + history lines); others keep numbers.
      cells.push(full === shown ? cell(shown, flagged ? 'caution' : 'cell') : { v: full, s: flagged ? 'caution' : 'cell' })
    })
    const maint = renderMaint(row.maintenance)
    cells.push({ v: withHistory(maint, row, 'maintenance'), s: 'cell' })
    cells.push(cell(eventsTrail(row.__events, v(row.timestamp)), 'cell'))
    grid.push(cells)
  })

  // Totals footer — one row per total, directly under the table. The name is
  // in the first columns and the VALUE sits under the column it is summed
  // from (Bags/Hr (25), Bags/Hr (50/1000), Kg/Hr). A missing total shows "—".
  const dash = (x: unknown) => (v(x) === '' ? '—' : v(x))
  const colOf = (key: string) => 1 + HOURLY_COLS.findIndex(c => c.key === key)  // +1 for Time
  const c25 = colOf('bags_per_hr'), c50 = colOf('bags_per_hr_50'), cKg = colOf('kg_per_hr')

  const totals: [string, number, string][] = [
    ['Total No. of Bags(25)', c25, dash(payload.bags_per_hr_total)],
  ]
  // (No combined "Total No. of Bags" row for the 50/1000 column — only the
  // per-size (50) / (1000) totals, when those sizes were used.)
  if (v(payload.bags_50_wt_total) !== '')   totals.push(['Total No. of Bags(50)', c50, v(payload.bags_50_wt_total)])
  if (v(payload.bags_1000_wt_total) !== '') totals.push(['Total No. of Bags(1000)', c50, v(payload.bags_1000_wt_total)])
  totals.push(['Total Kg./Hour Production / कुल किग्रा/घंटा', cKg, dash(payload.kg_per_hr_total)])

  totals.forEach(([name, col, value]) => {
    const r = grid.length
    const cells: Cell[] = Array.from({ length: width }, () => cell('', 'cell'))
    cells[0] = { v: name, s: 'total', noWidth: true }
    for (let i = 1; i < c25; i++) cells[i] = cell('', 'total')
    merges.push({ s: { r, c: 0 }, e: { r, c: c25 - 1 } })
    cells[col] = cell(value, 'total')
    grid.push(cells)
  })
  blank()
  blank()

  // ── Side-by-side summary tables: Blower | Production | Calibration ──
  const blowers = [
    { label: 'ID Blower', dp: v(payload.id_blower_dp), mr: v(payload.id_blower_mr) },
    { label: 'FD Blower', dp: v(payload.fd_blower_dp), mr: v(payload.fd_blower_mr) },
    { label: 'IFBD',      dp: v(payload.ifbd_dp),       mr: v(payload.ifbd_mr)      },
    { label: 'FBD %',     dp: v(payload.fbd_pct_dp),    mr: v(payload.fbd_pct_mr)   },
  ]
  // Startup / Packed Production are split by bag size (25 kg, 50/1000 kg) like
  // the website; submissions from before that change keep the single rows.
  const part = (label: string, key: string) => ({
    label,
    bags:  v(payload[`${key}_bags`]),
    qty:   v(payload[`${key}_qty`]),
    total: v(payload[key]),
  })
  const SPLIT_KEYS = ['startup_25', 'startup_50', 'packed_production_25', 'packed_production_50']
  const hasSplit = SPLIT_KEYS.some(k =>
    v(payload[`${k}_bags`]) !== '' || v(payload[`${k}_qty`]) !== '' || v(payload[k]) !== '')
  const prod = [
    part('Fine Powder', 'fine_powder'),
    part('Crust / Papadi', 'crust_papadi'),
    ...(hasSplit
      ? [
          part('Startup – 25 kg', 'startup_25'),
          part('Startup – 50/1000 kg', 'startup_50'),
          part('Packed Production – 25 kg', 'packed_production_25'),
          part('Packed Production – 50/1000 kg', 'packed_production_50'),
        ]
      : [
          part('Startup', 'startup'),
          part('Packed Production', 'packed_production'),
        ]),
  ]
  const cal = CAL_SENSORS.map(s => ({
    label: s.label,
    temp:  v(payload[`cal_${s.key}_temp`]),
    sens:  v(payload[`cal_${s.key}_sensor`]),
  }))
  const calDue = v(payload.calibration_due)

  const sec = (t: string): Cell => ({ v: t, s: 'section', noWidth: true })
  grid.push([sec('BLOWER READINGS'), cell(''), cell(''), cell(''), sec('PRODUCTION SUMMARY'), cell(''), cell(''), cell(''), cell(''), sec('CALIBRATION')])
  grid.push([
    cell('Blower', 'header'), cell('DP', 'header'), cell('MR', 'header'), cell(''),
    cell('Item', 'header'), cell('No. of Bags', 'header'), cell('Quantity (kg)', 'header'), cell('Total (kg)', 'header'), cell(''),
    cell('Sensor', 'header'), cell('Temp', 'header'), cell('Value', 'header'),
  ])

  // Rows down to the tallest block (production + its Total row, or calibration's 6).
  const maxLen = Math.max(6, prod.length + 1)
  for (let i = 0; i < maxLen; i++) {
    const b = blowers[i]
    const p = prod[i]
    const c = cal[i]
    const row: Cell[] = []
    if (b) row.push(cell(b.label, 'label'), cell(b.dp, 'cell'), cell(b.mr, 'cell'))
    else   row.push(cell(''), cell(''), cell(''))
    row.push(cell(''))
    if (p) {
      row.push(cell(p.label, 'label'), cell(p.bags, 'cell'), cell(p.qty, 'cell'), cell(p.total, 'cell'))
    } else if (i === prod.length) {
      row.push(cell('Total Production', 'grand'), cell('', 'grand'), cell('', 'grand'), cell(v(payload.total_production), 'grand'))
    } else {
      row.push(cell(''), cell(''), cell(''), cell(''))
    }
    row.push(cell(''))
    if (c)           row.push(cell(c.label, 'label'), cell(c.temp, 'cell'), cell(c.sens, 'cell'))
    else if (i === 5) row.push(cell('Cal. Due', 'label'), cell(calDue, 'cell'), cell('', 'cell'))
    grid.push(row)
  }

  blank()

  // ── Repacking Details Section ──
  const repackingData = Array.isArray(payload.repacking_details) ? payload.repacking_details : []
  if (repackingData.length > 0 || true) {  // Always show section (empty or with data)
    grid.push([{ v: 'REPACKING DETAILS', s: 'section', noWidth: true }])
    const repMergeRow = grid.length - 1
    merges.push({ s: { r: repMergeRow, c: 0 }, e: { r: repMergeRow, c: 7 } })

    // Repacking headers with text wrapping for long names
    grid.push([
      cell('OLD\nMATERIAL', 'header'),
      cell('NO. OF\nOLD BAGS', 'header'),
      cell('OLD QTY\n(KG)', 'header'),
      cell('OLD\nTOTAL (KG)', 'header'),
      cell('NEW\nMATERIAL', 'header'),
      cell('NO. OF\nNEW BAGS', 'header'),
      cell('NEW QTY\n(KG)', 'header'),
      cell('NEW\nTOTAL (KG)', 'header'),
    ])

    // Repacking data rows (empty or with data)
    if (repackingData.length > 0) {
      repackingData.forEach(rep => {
        grid.push([
          cell(v(rep.old_material), 'cell'),
          cell(v(rep.old_bags), 'cell'),
          cell(v(rep.old_qty), 'cell'),
          cell(v(rep.old_total), 'cell'),
          cell(v(rep.new_material), 'cell'),
          cell(v(rep.new_bags), 'cell'),
          cell(v(rep.new_qty), 'cell'),
          cell(v(rep.new_total), 'cell'),
        ])
      })
    } else {
      // Show 3 empty rows if no data
      for (let i = 0; i < 3; i++) {
        grid.push([
          cell('', 'cell'),
          cell('', 'cell'),
          cell('', 'cell'),
          cell('', 'cell'),
          cell('', 'cell'),
          cell('', 'cell'),
          cell('', 'cell'),
          cell('', 'cell'),
        ])
      }
    }

    blank()
  }

  blank()
  // Time the log sheet was saved (sent by the website); a retry keeps the original time.
  const savedIso = v(payload.saved_at)
  const savedAt = (savedIso ? new Date(savedIso) : new Date()).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: true })
  grid.push([cell('Saved at', 'meta'), free(`${savedAt} IST`)])

  return { grid, merges }
}

// Plain black-and-white styling (no colours) so it prints cleanly.
const THIN = { style: 'thin', color: { rgb: '000000' } }
const BORDER = { top: THIN, bottom: THIN, left: THIN, right: THIN }
const CENTER = { horizontal: 'center', vertical: 'center', wrapText: true }
const FONT = { name: 'Calibri', sz: 10 }
const STYLES: Record<StyleKey, Record<string, unknown>> = {
  title:   { font: { ...FONT, bold: true, sz: 14 }, alignment: CENTER },
  meta:    { font: { ...FONT, bold: true } },
  section: { font: { ...FONT, bold: true, sz: 11 } },
  header:  { font: { ...FONT, bold: true }, alignment: CENTER, border: BORDER },
  cell:    { font: FONT, alignment: CENTER, border: BORDER },
  label:   { font: { ...FONT, bold: true }, alignment: { vertical: 'center', wrapText: true }, border: BORDER },
  caution: { font: { ...FONT, bold: true }, alignment: CENTER, border: BORDER },
  total:   { font: { ...FONT, bold: true }, alignment: { horizontal: 'center', vertical: 'center' }, border: BORDER },
  grand:   { font: { ...FONT, bold: true }, alignment: { vertical: 'center' }, border: BORDER },
}
// Width (in characters) a value needs on one line.
function textWidth(val: string | number): number {
  return String(val).split('\n').reduce((m, line) => Math.max(m, line.length), 0)
}
// Longest single word — a wrapped header only needs to fit its longest word.
function wordWidth(val: string | number): number {
  return String(val).split(/[\s\n]+/).reduce((m, w) => Math.max(m, w.length), 0)
}

const MAX_COL = 18   // long text (remarks, maintenance, labels) wraps instead of widening the column

// Print setup the library cannot write: A4 landscape, fit all columns on one
// page width (as many pages tall as needed). Injected into the sheet XML.
function addPrintSetup(xlsxBytes: Uint8Array): string {
  const CFB = XLSX.CFB
  const zip = CFB.read(xlsxBytes, { type: 'array' })
  const entry = CFB.find(zip, '/xl/worksheets/sheet1.xml')
  if (!entry || !entry.content) throw new Error('xlsx: sheet1.xml not found')
  {
    let xml = new TextDecoder().decode(entry.content as Uint8Array)
    const fit = '<pageSetUpPr fitToPage="1"/>'
    if (/<sheetPr\b[^>]*\/>/.test(xml)) {
      xml = xml.replace(/<sheetPr\b([^>]*)\/>/, `<sheetPr$1>${fit}</sheetPr>`)
    } else if (/<sheetPr\b[^>]*>/.test(xml)) {
      xml = xml.replace(/(<sheetPr\b[^>]*>)/, `$1${fit}`)
    } else {
      xml = xml.replace(/(<worksheet\b[^>]*>)/, `$1<sheetPr>${fit}</sheetPr>`)
    }
    const setup = '<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>'
    xml = /<pageMargins\b[^>]*\/>/.test(xml)
      ? xml.replace(/(<pageMargins\b[^>]*\/>)/, `$1${setup}`)
      : xml.replace('</worksheet>', `${setup}</worksheet>`)
    entry.content = new TextEncoder().encode(xml)
  }
  return CFB.write(zip, { type: 'base64', fileType: 'zip', compression: true }) as string
}

/** Build the report as an .xlsx file and return it base64-encoded. */
function buildXlsxBase64(payload: Record<string, unknown>): string {
  const { grid, merges } = buildGrid(payload)
  // Unstyled blanks are left truly empty so neighbouring text can overflow.
  const aoa = grid.map(r => r.map(c => (c.v === '' && !c.s ? null : c.v)))
  const ws = XLSX.utils.aoa_to_sheet(aoa)

  grid.forEach((r, ri) => r.forEach((c, ci) => {
    if (!c.s) return
    const ref = XLSX.utils.encode_cell({ r: ri, c: ci })
    if (!ws[ref]) ws[ref] = { t: 's', v: '' }
    ws[ref].s = STYLES[c.s]
  }))

  // Column widths: fit the data (headers wrap, so they only need their
  // longest word); long text wraps at MAX_COL characters.
  const nCols = grid.reduce((m, r) => Math.max(m, r.length), 0)
  const widths = Array.from({ length: nCols }, () => 5)
  grid.forEach(r => r.forEach((c, ci) => {
    if (c.noWidth || c.v === '' || c.v === null) return
    // An edited cell (value + history lines) only needs room for its value and
    // a time ("11:57:14 pm"); the longer "Previous: …" lines wrap.
    const str = String(c.v)
    const need = c.s === 'header'
      ? wordWidth(c.v)
      : str.includes('\n')
        ? Math.min(MAX_COL, Math.max(str.split('\n')[0].length, 12))
        : Math.min(MAX_COL, textWidth(c.v))
    widths[ci] = Math.max(widths[ci], need + 1)
  }))
  ws['!cols'] = widths.map(wch => ({ wch }))
  ws['!merges'] = merges

  // Row heights for wrapped text (Excel does not grow rows by itself).
  ws['!rows'] = grid.map((r, ri) => {
    if (ri === 0) return { hpt: 22 }
    let lines = 1
    r.forEach((c, ci) => {
      if (!c.s || c.noWidth || c.v === '' || c.v === null) return
      const w = Math.max(1, widths[ci] - 1)
      const n = c.s === 'header'
        ? String(c.v).split(/\s+/).reduce((acc, word) => {
            // greedy word wrap
            const last = acc[acc.length - 1]
            if (last.length && (last + ' ' + word).length > w) acc.push(word); else acc[acc.length - 1] = last ? last + ' ' + word : word
            return acc
          }, ['']).length
        : String(c.v).split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / w)), 0)
      lines = Math.max(lines, n)
    })
    return lines > 1 ? { hpt: 13.5 * lines } : {}
  })
  ws['!margins'] = { left: 0.25, right: 0.25, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 }

  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Dryer Log')
  const bytes = XLSX.write(wb, { bookType: 'xlsx', type: 'array', compression: true }) as ArrayBuffer
  return addPrintSetup(new Uint8Array(bytes))
}
// ── Google OAuth ──────────────────────────────────────────────────────────────

async function getAccessToken(saJson: Record<string, string>, subject: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const b64url = (obj: unknown) =>
    btoa(JSON.stringify(obj)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')

  const sigInput = `${b64url({ alg:'RS256', typ:'JWT' })}.${b64url({
    iss: saJson.client_email,
    sub: subject,
    scope: 'https://www.googleapis.com/auth/gmail.send',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now, exp: now + 3600,
  })}`

  const pemBody = saJson.private_key
    .replace(/-----BEGIN PRIVATE KEY-----/,'')
    .replace(/-----END PRIVATE KEY-----/,'')
    .replace(/\s+/g,'')
  const der = Uint8Array.from(atob(pemBody), c => c.charCodeAt(0))
  const key = await crypto.subtle.importKey(
    'pkcs8', der.buffer,
    { name:'RSASSA-PKCS1-v1_5', hash:'SHA-256' },
    false, ['sign'],
  )
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(sigInput))
  const jwt = `${sigInput}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}`

  const res  = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }),
  })
  const data = await res.json() as { access_token?: string; error?: string }
  if (!data.access_token) throw new Error(`OAuth failed: ${data.error ?? JSON.stringify(data)}`)
  return data.access_token
}

// ── UTF-8 safe base64 ───────────────────────────────────────────────────────
function utf8ToB64(str: string): string {
  const bytes = new TextEncoder().encode(str)
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary)
}

// ── Send via Gmail API (with Excel attachment) ────────────────────────────────

async function sendEmail(payload: Record<string, unknown>): Promise<void> {
  const saB64  = env('GMAIL_SERVICE_ACCOUNT_KEYS_BASE64')
  const sender = env('GMAIL_SENDER')
  const toRaw  = env('GMAIL_TO')
  const ccRaw  = env('GMAIL_CC')

  if (!saB64 || !sender || !toRaw) throw new Error('Missing required email secrets')

  // Empty-form guard: skip when the WHOLE form has no hourly data.
  const guardRows = Array.isArray(payload.rows) ? payload.rows : []
  const hasAnyData = guardRows.some(r => {
    if (!r || typeof r !== 'object') return false
    const row = r as Record<string, unknown>
    return HOURLY_COLS.some(col => {
      const val = row[col.key]
      return val !== undefined && val !== null && String(val).trim() !== ''
    })
  })
  if (!hasAnyData) {
    console.log('[send-dryer-email] Skipped — form has no hourly data (empty payload).')
    return
  }

  const saJson      = JSON.parse(atob(saB64)) as Record<string, string>
  const accessToken = await getAccessToken(saJson, sender)

  const dryerType  = String(payload.dryer_type ?? '')
  const dryerLabel = dryerType === 'new' ? 'New Dryer' : 'Old Dryer'
  const date       = v(payload.date)
  const operator   = v(payload.operator) || '—'
  const incharge   = v(payload.incharge) || '—'
  const subject    = `Shakti Synergetics — Dryer Record | ${dryerLabel} | ${date}`

  const xlsxB64 = buildXlsxBase64(payload)
  const xlsxFileName = `Dryer_Log_${dryerLabel.replace(/\s+/g, '')}_${date || 'report'}.xlsx`

  // Short HTML body
  const bodyHtml = `<!DOCTYPE html><html><head><meta charset="UTF-8"></head>
<body style="font-family:Arial,sans-serif;color:#222;font-size:14px;line-height:1.6;">
  <p><strong>Dryer Log Sheet — ${dryerLabel}</strong></p>
  <table style="border-collapse:collapse;font-size:13px;">
    <tr><td style="padding:2px 12px 2px 0;color:#888;">Date</td><td style="font-weight:600;">${date}</td></tr>
    <tr><td style="padding:2px 12px 2px 0;color:#888;">Operator</td><td style="font-weight:600;">${operator}</td></tr>
    <tr><td style="padding:2px 12px 2px 0;color:#888;">Incharge</td><td style="font-weight:600;">${incharge}</td></tr>
  </table>
  <p>The full dryer log report (hourly readings, blower readings, production summary and calibration) is attached as an Excel (.xlsx) file.</p>
  <p style="color:#999;font-size:11px;">Automated email from Shakti Synergetics — Dryer Log System. Do not reply.</p>
</body></html>`

  const toList = toRaw.split(',').map(s => s.trim()).filter(Boolean)
  const ccList = ccRaw ? ccRaw.split(',').map(s => s.trim()).filter(Boolean) : []

  // RFC 2047 encode subject for unicode safety.
  const encodedSubject = `=?UTF-8?B?${utf8ToB64(subject)}?=`

  // Build a multipart/mixed message: HTML body + Excel attachment.
  const boundary = `----=_Part_${Date.now()}`

  const rawLines = [
    `From: Shakti Synergetics <${sender}>`,
    `To: ${toList.join(', ')}`,
    ...(ccList.length ? [`Cc: ${ccList.join(', ')}`] : []),
    `Subject: ${encodedSubject}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    utf8ToB64(bodyHtml),
    '',
    `--${boundary}`,
    `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet; name="${xlsxFileName}"`,
    'Content-Transfer-Encoding: base64',
    `Content-Disposition: attachment; filename="${xlsxFileName}"`,
    '',
    xlsxB64.replace(/.{76}/g, '$&\r\n'),   // MIME: base64 in 76-char lines
    '',
    `--${boundary}--`,
  ]

  const rawB64 = utf8ToB64(rawLines.join('\r\n'))
    .replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')

  const res  = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/${encodeURIComponent(sender)}/messages/send`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw: rawB64 }),
    },
  )
  const data = await res.json() as { id?: string; error?: unknown }
  if (!res.ok) throw new Error(`Gmail API error: ${JSON.stringify(data)}`)
  console.log('[send-dryer-email] Sent with Excel attachment. Message ID:', data.id)
}

// ── Retry queue ─────────────────────────────────────────────────────────────

// Dedup key for an entry = dryer_type|date. One email per entry, ever.
function dedupKey(payload: Record<string, unknown>): string {
  return `${String(payload.dryer_type ?? '')}|${v(payload.date)}`
}

async function queueForRetry(payload: Record<string, unknown>, errorMsg: string): Promise<void> {
  try {
    const sb = adminClient()
    const dryerLabel = payload.dryer_type === 'new' ? 'New Dryer' : 'Old Dryer'
    // Upsert on dedup_key so a failed send that was already claimed just updates
    // the error instead of creating a second row.
    await sb.from('email_queue').upsert({
      dedup_key:     dedupKey(payload),
      subject:       `[Dryer Log] ${dryerLabel} | ${v(payload.date)}`,
      payload,
      status:        'pending',
      error:         errorMsg,
      next_retry_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    }, { onConflict: 'dedup_key' })
    console.log('[send-dryer-email] Queued for retry.')
  } catch (e) {
    console.error('[send-dryer-email] Failed to queue for retry:', e)
  }
}

async function processRetryQueue(): Promise<void> {
  const sb = adminClient()
  const { data: rows, error } = await sb
    .from('email_queue')
    .select('*')
    .eq('status', 'pending')
    .lte('next_retry_at', new Date().toISOString())
    .lt('retry_count', MAX_RETRIES)
    .order('created_at', { ascending: true })
    .limit(10)

  if (error) { console.error('[retry] Failed to fetch queue:', error.message); return }
  if (!rows || rows.length === 0) { console.log('[retry] No pending emails.'); return }

  console.log(`[retry] Processing ${rows.length} pending email(s).`)

  for (const row of rows) {
    try {
      await sendEmail(row.payload as Record<string, unknown>)
      await sb.from('email_queue').update({
        status: 'sent', last_tried_at: new Date().toISOString(), error: null,
      }).eq('id', row.id)
      console.log(`[retry] Row ${row.id} sent successfully.`)
    } catch (e) {
      const msg       = e instanceof Error ? e.message : String(e)
      const newCount  = (row.retry_count ?? 0) + 1
      const isFinal   = newCount >= MAX_RETRIES
      await sb.from('email_queue').update({
        status:        isFinal ? 'failed' : 'pending',
        retry_count:   newCount,
        last_tried_at: new Date().toISOString(),
        next_retry_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
        error:         msg,
      }).eq('id', row.id)
      console.error(`[retry] Row ${row.id} failed (attempt ${newCount}): ${msg}`)
    }
  }
}

// ── Main handler ──────────────────────────────────────────────────────────────

const CORS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, apikey, x-client-info',
}

const json = (obj: unknown, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS })

  try {
    const body = await req.json() as Record<string, unknown>

    if (body._retry === true) {
      await processRetryQueue()
      return json({ ok: true, mode: 'retry' })
    }

    // ── Dedup claim (Idea 4) ──────────────────────────────────────────────
    // Try to claim this entry's dedup_key by inserting a row. The unique index
    // on dedup_key means a second attempt for the SAME entry is rejected, so
    // we never send a duplicate — even across the cron retry path.
    const key = dedupKey(body)
    const sb  = adminClient()
    let claimId: number | null = null
    try {
      const { data, error } = await sb.from('email_queue').insert({
        dedup_key:     key,
        subject:       `[Dryer Log] ${body.dryer_type === 'new' ? 'New Dryer' : 'Old Dryer'} | ${v(body.date)}`,
        payload:       body,
        status:        'pending',
        next_retry_at: new Date().toISOString(),
      }).select('id').single()

      if (error) {
        // 23505 = unique violation → already claimed/sent for this entry → skip.
        if (error.code === '23505') {
          console.log('[send-dryer-email] Duplicate entry — email already handled for', key)
          return json({ ok: true, duplicate: true })
        }
        throw error
      }
      claimId = data?.id ?? null
    } catch (e) {
      // If the claim write itself fails (DB down), fall through to a plain send
      // so an email still goes out; dedup is best-effort in that rare case.
      console.warn('[send-dryer-email] Dedup claim failed, sending without claim:', e)
    }

    try {
      await sendEmail(body)
      // Mark the claimed row as sent.
      if (claimId !== null) {
        await sb.from('email_queue').update({
          status: 'sent', last_tried_at: new Date().toISOString(), error: null,
        }).eq('id', claimId)
      }
      return json({ ok: true })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      console.error('[send-dryer-email] Send failed, leaving row pending for retry:', msg)
      // Leave the claimed row pending (cron will retry it). If there was no
      // claim, queueForRetry upserts one.
      if (claimId !== null) {
        await sb.from('email_queue').update({
          status: 'pending', error: msg,
          next_retry_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
        }).eq('id', claimId)
      } else {
        await queueForRetry(body, msg)
      }
      return json({ ok: false, queued: true, error: msg })
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.error('[send-dryer-email] Unexpected error:', msg)
    return json({ error: msg }, 500)
  }
})
