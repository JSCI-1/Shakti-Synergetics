/**
 * send-batch-email — Supabase Edge Function
 *
 * Emails a Batch Operator report as a styled .xlsx attachment when the
 * operator presses the final Save button on any of the three tabs:
 *   kind = 'process'     → Process Job Card      (saved to process_job_cards)
 *   kind = 'traceability'→ Batch Traceability     (saved to batch_traceability)
 *   kind = 'consumption' → Slurry Consumption     (saved to slurry_consumption)
 *
 * Uses the same Gmail secrets as the QC email function:
 *   QC_GMAIL_SERVICE_ACCOUNT_KEYS_BASE64  (falls back to GMAIL_SERVICE_ACCOUNT_KEYS_BASE64)
 *   QC_GMAIL_SENDER                       (falls back to GMAIL_SENDER)
 *   QC_GMAIL_TO   — required: recipient list
 *   QC_GMAIL_CC   — optional: CC list
 *
 * Two modes:
 *   1. Normal call  { kind, dedup_key, subject, file_name, summary, ops }
 *      → claim dedup_key in batch_email_queue → build .xlsx → send via Gmail
 *      → on failure leave row pending for retry
 *   2. Retry call   { _retry: true }
 *      → resend pending rows from batch_email_queue (up to 3 attempts)
 *
 * Own queue table: public.batch_email_queue (migration 075).
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// ═══════════════════════════════════════════════════════════════════════════
// XLSX WRITER  (same dependency-free writer as send-qc-email)
// ═══════════════════════════════════════════════════════════════════════════
export type Op =
  | { op: 'banner'; text: string }
  | { op: 'sub';    text: string }
  | { op: 'blank' }
  | { op: 'info';   pairs: [string, string][] }
  | { op: 'title';  text: string; span?: number }
  | { op: 'head';   cols: string[] }
  | { op: 'group';  text: string; span?: number }
  | { op: 'row';    cols: (string | number)[] }

// Column widths (characters). The batch traceability report uses a wider
// grid so tank names fit; other reports use the standard 6-col grid.
const WIDTHS_STD  = [48, 36, 20, 20, 18, 18]       // standard 6-col
const GRID_COLS   = WIDTHS_STD.length

const COLOR = {
  // Simple black and white only - no fancy colors
  dark: 'FFFFFFFF',   // White background (was black)
  head: 'FFFFFFFF',   // White background (was tan)
  soft: 'FFFFFFFF',   // White background (was light tan)
  group: 'FFFFFFFF',  // White background (was tan)
  gold: 'FFFFFFFF', orange: 'FFFFFFFF', headText: 'FF000000',
}

const encT = new TextEncoder()

function xmlEsc(s: unknown): string {
  return String(s ?? '')
    // deno-lint-ignore no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}
const colLetter = (i: number): string => {
  if (i < 26) return String.fromCharCode(65 + i)
  return String.fromCharCode(64 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26))
}
const lineCount = (text: unknown, width: number): number =>
  Math.max(1, ...String(text ?? '').split('\n').map(t => Math.ceil(t.length / (width * 0.95))))

interface Style {
  bold?: boolean; size?: number; fill?: string
  border?: 'thin' | 'bottomMedium'
  h?: 'left' | 'center' | 'right'; v?: 'center' | 'top'
  wrap?: boolean; indent?: number
}

class Styles {
  fonts:   string[] = ['<font><sz val="11"/><color rgb="FF000000"/><name val="Calibri"/><family val="2"/></font>']
  fills:   string[] = ['<fill><patternFill patternType="none"/></fill>','<fill><patternFill patternType="gray125"/></fill>']
  borders: string[] = ['<border><left/><right/><top/><bottom/><diagonal/></border>']
  xfs:     string[] = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>']
  private cache = new Map<string, number>()

  private idx(list: string[], item: string): number {
    const i = list.indexOf(item); if (i >= 0) return i; list.push(item); return list.length - 1
  }
  get(s: Style): number {
    const key = JSON.stringify(s); const hit = this.cache.get(key); if (hit !== undefined) return hit
    const font = `<font>${s.bold ? '<b/>' : ''}<sz val="${s.size ?? 11}"/><color rgb="FF000000"/><name val="Calibri"/><family val="2"/></font>`
    const fill = this.fills[0]
    const edge = (n: string) => `<${n} style="thin"><color rgb="FF000000"/></${n}>`
    const border = s.border === 'thin'
      ? `<border>${edge('left')}${edge('right')}${edge('top')}${edge('bottom')}<diagonal/></border>`
      : s.border === 'bottomMedium'
        ? `<border><left/><right/><top/><bottom style="medium"><color rgb="FF000000"/></bottom><diagonal/></border>`
        : this.borders[0]
    const fontId   = this.idx(this.fonts,   font)
    const fillId   = this.idx(this.fills,   fill)
    const borderId = this.idx(this.borders, border)
    const align = `<alignment${s.h ? ` horizontal="${s.h}"` : ''} vertical="${s.v ?? 'center'}"${s.wrap ? ' wrapText="1"' : ''}${s.indent ? ` indent="${s.indent}"` : ''}/>`
    const xf = `<xf numFmtId="0" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${align}</xf>`
    const id = this.idx(this.xfs, xf); this.cache.set(key, id); return id
  }
  toXml(): string {
    const list = (tag: string, items: string[]) => `<${tag} count="${items.length}">${items.join('')}</${tag}>`
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      list('fonts', this.fonts) + list('fills', this.fills) + list('borders', this.borders) +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      list('cellXfs', this.xfs) +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      '</styleSheet>'
  }
}

const NUMERIC = /^-?(0|[1-9]\d{0,14})(\.\d{1,10})?$/
function cellXml(ref: string, value: unknown, style: number): string {
  const v = value === null || value === undefined ? '' : String(value)
  if (v === '') return `<c r="${ref}" s="${style}"/>`
  if (NUMERIC.test(v)) return `<c r="${ref}" s="${style}"><v>${v}</v></c>`
  return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(v)}</t></is></c>`
}

// Standard ops-based sheet builder (same as send-qc-email)
function buildSheet(ops: Op[], st: Styles, widths = WIDTHS_STD): string {
  const rows: string[] = []
  const merges: string[] = []
  const GCOLS = widths.length
  let r = 0
  const pushRow = (cells: string[], height: number) => {
    r += 1; rows.push(`<row r="${r}" ht="${height}" customHeight="1">${cells.join('')}</row>`); return r
  }
  const rowHeight = (vals: unknown[]) =>
    Math.max(18, Math.max(1, ...vals.map((v, i) => lineCount(v, widths[i] ?? 18))) * 15 + 4)
  const spanRow = (text: string, span: number, style: number, first: number, height: number) => {
    const n = Math.min(Math.max(span, 1), GCOLS)
    const cells: string[] = []
    const rowNo = r + 1
    for (let i = 0; i < n; i++) cells.push(cellXml(`${colLetter(i)}${rowNo}`, i === 0 ? text : '', i === 0 ? first : style))
    pushRow(cells, height)
    if (n > 1) merges.push(`A${rowNo}:${colLetter(n - 1)}${rowNo}`)
  }
  for (const o of ops) {
    switch (o.op) {
      case 'banner': {
        const s = st.get({ border: 'thin' })
        const f = st.get({ bold: true, size: 15, border: 'thin', h: 'left', indent: 1 })
        spanRow(o.text, GCOLS, s, f, 25); break
      }
      case 'sub': {
        const s = st.get({ border: 'bottomMedium' })
        const f = st.get({ bold: true, size: 12, border: 'bottomMedium', h: 'left', indent: 1 })
        spanRow(o.text, GCOLS, s, f, 22); break
      }
      case 'blank': pushRow([], 10); break
      case 'info':
        for (const [k, val] of o.pairs) {
          const a = st.get({ bold: true, border: 'thin', wrap: true, h: 'left', indent: 1 })
          const b = st.get({ border: 'thin', wrap: true, h: 'left', indent: 1 })
          const rowNo = r + 1
          pushRow([cellXml(`A${rowNo}`, k, a), cellXml(`B${rowNo}`, val, b)], rowHeight([k, val]))
        }
        break
      case 'title': {
        const s = st.get({ border: 'thin' })
        const f = st.get({ bold: true, size: 12, border: 'thin', h: 'left', indent: 1 })
        spanRow(o.text, o.span ?? 4, s, f, 22); break
      }
      case 'group': {
        const s = st.get({ fill: COLOR.group, border: 'thin' })
        const f = st.get({ bold: true, fill: COLOR.group, border: 'thin', h: 'left', indent: 1 })
        spanRow(o.text, o.span ?? 4, s, f, 20); break
      }
      case 'head': {
        const rowNo = r + 1
        const cells = o.cols.slice(0, GCOLS).map((c, i) =>
          cellXml(`${colLetter(i)}${rowNo}`, c, st.get({
            bold: true, border: 'thin', wrap: true,
            h: i < 2 ? 'left' : 'center', indent: i < 2 ? 1 : 0,
          })))
        pushRow(cells, rowHeight(o.cols)); break
      }
      case 'row': {
        const rowNo = r + 1
        const cells = o.cols.slice(0, GCOLS).map((c, i) =>
          cellXml(`${colLetter(i)}${rowNo}`, c, st.get({
            border: 'thin', wrap: true, h: i < 2 ? 'left' : 'center', indent: i < 2 ? 1 : 0,
          })))
        pushRow(cells, rowHeight(o.cols)); break
      }
    }
  }
  const cols = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' +
    `<dimension ref="A1:${colLetter(GCOLS - 1)}${Math.max(r, 1)}"/>` +
    '<sheetViews><sheetView showGridLines="1" workbookViewId="0"/></sheetViews>' +
    '<sheetFormatPr defaultRowHeight="15"/>' +
    `<cols>${cols}</cols>` +
    `<sheetData>${rows.join('')}</sheetData>` +
    (merges.length ? `<mergeCells count="${merges.length}">${merges.map(m => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : '') +
    '<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>' +
    '<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>' +
    '</worksheet>'
}

// ── Traceability wide-table sheet builder ──────────────────────────────────
// The traceability report has 15 columns with two merged header rows, which
// cannot be expressed as ops. It is built directly here.
const TRACE_COLS = [
  { w: 10 },   // Batch No.
  { w: 26 }, { w: 13 }, { w: 13 },  // Batch Charge In: Tank Start Stop
  { w: 26 }, { w: 13 }, { w: 13 },  // High Speed Mixing: Tank Start Stop
  { w: 10 }, { w: 13 }, { w: 13 },  // Transfer HS to LS: Tank Start Stop
  { w: 13 }, { w: 13 },              // 1st Storage: Start Stop
  { w: 13 }, { w: 13 },              // 2nd Storage: Start Stop
  { w: 12 },                         // Finish Slurry: Tank only
]
const TRACE_NCOLS = TRACE_COLS.length

const TANK_LABELS: Record<string, string> = {
  'Attrition-1st-1.6MT': '1st Attrition Mill - 1.6 MT',
  'Attrition-2nd-1.2MT': '2nd Attrition Mill - 1.2 MT',
  'HST-1st-8MT': 'HST 1st - 8 MT', 'HST-2nd-6MT': 'HST 2nd - 6 MT',
  'HS-1(6000)': 'HS-1 (6000)', 'HS-2(4000)': 'HS-2 (4000)',
  'HS-3(6000)': 'HS-3 (6000)', 'NM(2000)': 'NM (2000)',
  'LST1': 'LST 1', 'LST2': 'LST 2', 'LST1/2': 'LST 1/2',
  'FST 1/2': 'FST 1/2', 'FST 1': 'FST 1', 'FST 2': 'FST 2',
}
const tl = (v: unknown) => TANK_LABELS[String(v ?? '')] || String(v ?? '') || '--'

function fmt12(v: unknown): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v ?? '').trim())
  if (!m) return '--'
  const h = parseInt(m[1], 10); if (isNaN(h) || h > 23) return '--'
  const h12 = h % 12 === 0 ? 12 : h % 12
  return `${String(h12).padStart(2, '0')}:${m[2]} ${h >= 12 ? 'PM' : 'AM'}`
}
const sh = (v: unknown) => (v === '' || v === null || v === undefined) ? '--' : String(v)

function buildTraceabilitySheet(
  date: string, savedAt: string, checkedBy: string, approvedBy: string,
  traceRows: Record<string, unknown>[],
  totals: { hs1: string; hs2: string; hs3: string; nm: string },
): string {
  const st = new Styles()
  const rowsXml: { ht: number; cells: string }[] = []
  const merges: string[] = []
  let r = 0

  // track widths per column (skip merged banner/title rows)
  const maxLen = new Array<number>(TRACE_NCOLS).fill(0)
  function trackW(vals: unknown[]) {
    vals.forEach((v, i) => { if (i < TRACE_NCOLS) { const l = String(v ?? '').length; if (l > maxLen[i]) maxLen[i] = l } })
  }

  function pushRow(defs: { ref: string; val: unknown; sid: number }[], ht: number) {
    r++
    trackW(defs.map(d => d.val))
    rowsXml.push({ ht, cells: defs.map(d => cellXml(d.ref, d.val, d.sid)).join('') })
  }
  function C(col: number, val: unknown, sid: number) { return { ref: `${colLetter(col)}${r + 1}`, val, sid } }
  function blankCell(col: number, sid: number) { return C(col, '', sid) }

  const sBanner  = st.get({ bold: true, size: 13, border: 'thin', h: 'left', indent: 1 })
  const sBlank   = st.get({ border: 'thin' })
  const sLbl     = st.get({ bold: true, size: 9, border: 'thin', h: 'left', indent: 1 })
  const sVal     = st.get({ size: 9, border: 'thin', h: 'left', indent: 1 })
  const sGrp     = st.get({ bold: true, size: 9, border: 'thin', h: 'center', v: 'center', wrap: true })
  const sSub     = st.get({ bold: true, size: 9, border: 'thin', h: 'center', v: 'center', wrap: true })
  const sData    = st.get({ size: 9, border: 'thin', h: 'center', v: 'center' })
  const sDataB   = st.get({ bold: true, size: 9, border: 'thin', h: 'center', v: 'center' })
  const sTHdr    = st.get({ bold: true, size: 9, border: 'thin', h: 'left', indent: 1 })
  const sTVal    = st.get({ size: 9, border: 'thin', h: 'center' })

  // ROW 1: Banner (merged, skip width tracking)
  {
    const defs = [C(0, 'Shakti Synergetics  -  Batch Operator  |  Batch Traceability Records', sBanner)]
    for (let i = 1; i < TRACE_NCOLS; i++) defs.push(blankCell(i, sBlank))
    r++; merges.push(`A${r}:${colLetter(TRACE_NCOLS - 1)}${r}`)
    rowsXml.push({ ht: 26, cells: defs.map(d => cellXml(d.ref, d.val, d.sid)).join('') })
  }
  // ROW 2: Info
  {
    const info: [string, string][] = [
      ['Date', date], ['Checked By', checkedBy || '--'],
      ['Approved By', approvedBy || '--'], ['Saved At', savedAt],
    ]
    const defs: { ref: string; val: unknown; sid: number }[] = []
    let col = 0
    for (const [k, v] of info) {
      defs.push(C(col, k, sLbl)); defs.push(C(col + 1, v, sVal)); col += 2
    }
    while (col < TRACE_NCOLS) { defs.push(blankCell(col, sVal)); col++ }
    pushRow(defs, 18)
  }
  // ROW 3: Group headers
  {
    const groups = [
      { label: 'Batch No.', col: 0, span: 1 },
      { label: 'Batch Charge In', col: 1, span: 3 },
      { label: 'High Speed Mixing', col: 4, span: 3 },
      { label: 'Transfer HS to LS (LST 1/2)', col: 7, span: 3 },
      { label: '1st Storage', col: 10, span: 2 },
      { label: '2nd Storage', col: 12, span: 2 },
      { label: 'Finish Slurry', col: 14, span: 1 },
    ]
    const defs: { ref: string; val: unknown; sid: number }[] = []
    for (const g of groups) {
      defs.push(C(g.col, g.label, sGrp))
      for (let i = 1; i < g.span; i++) defs.push(blankCell(g.col + i, sBlank))
      if (g.span > 1) merges.push(`${colLetter(g.col)}${r + 1}:${colLetter(g.col + g.span - 1)}${r + 1}`)
    }
    r++; rowsXml.push({ ht: 28, cells: defs.map(d => cellXml(d.ref, d.val, d.sid)).join('') })
  }
  // ROW 4: Sub-headers
  {
    const labels = ['Batch No.', 'Tank', 'Start', 'Stop', 'Tank', 'Start', 'Stop', 'Tank', 'Start', 'Stop', 'Start', 'Stop', 'Start', 'Stop', 'Tank']
    const defs = labels.map((l, i) => C(i, l, sSub))
    pushRow(defs, 20)
  }
  // DATA ROWS
  for (const row of traceRows) {
    const vals: unknown[] = [
      sh(row.batch_no),
      tl(row.charge_tank), fmt12(row.charge_start), fmt12(row.charge_stop),
      tl(row.hs_tank),     fmt12(row.hs_start),     fmt12(row.hs_stop),
      tl(row.lst_tank),    fmt12(row.lst_start),     fmt12(row.lst_stop),
      fmt12(row.s1_start), fmt12(row.s1_stop),
      fmt12(row.s2_start), fmt12(row.s2_stop),
      tl(row.finish_tank),
    ]
    const defs = vals.map((v, i) => C(i, v, i === 0 ? sDataB : sData))
    pushRow(defs, 18)
  }
  // BLANK
  r++; rowsXml.push({ ht: 8, cells: '' })
  // TOTAL RUNNING HOURS title (merged, skip tracking)
  {
    const defs = [C(0, 'Total Running Hours', sTHdr)]
    for (let i = 1; i < TRACE_NCOLS; i++) defs.push(blankCell(i, sBlank))
    r++; merges.push(`A${r}:${colLetter(TRACE_NCOLS - 1)}${r}`)
    rowsXml.push({ ht: 20, cells: defs.map(d => cellXml(d.ref, d.val, d.sid)).join('') })
  }
  for (const [lbl, val] of [
    ['HS-1 (6000 Lt.)', totals.hs1 || '--'], ['HS-2 (4000 Lt.)', totals.hs2 || '--'],
    ['HS-3 (6000 Lt.)', totals.hs3 || '--'], ['NM (2000 Lt.)',   totals.nm  || '--'],
  ] as [string, string][]) {
    const defs = [C(0, lbl, sTHdr), C(1, val, sTVal)]
    for (let i = 2; i < TRACE_NCOLS; i++) defs.push(blankCell(i, sBlank))
    pushRow(defs, 18)
  }

  // Compute widths from tracked content
  const cols = maxLen
    .map((len, i) => {
      const base = Math.max(len * 1.15 + 1, TRACE_COLS[i]?.w ?? 8)
      return `<col min="${i + 1}" max="${i + 1}" width="${base.toFixed(1)}" customWidth="1"/>`
    })
    .join('')

  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' +
    `<dimension ref="A1:${colLetter(TRACE_NCOLS - 1)}${Math.max(r, 1)}"/>` +
    '<sheetViews><sheetView showGridLines="1" workbookViewId="0"/></sheetViews>' +
    '<sheetFormatPr defaultRowHeight="14"/>' +
    `<cols>${cols}</cols>` +
    `<sheetData>${rowsXml.map((row, i) => `<row r="${i + 1}" ht="${row.ht}" customHeight="1">${row.cells}</row>`).join('')}</sheetData>` +
    (merges.length ? `<mergeCells count="${merges.length}">${merges.map(m => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : '') +
    '<pageMargins left="0.3" right="0.3" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>' +
    '<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>' +
    '</worksheet>'
}

// ── ZIP builder (same as send-qc-email) ────────────────────────────────────
const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
function crc32(data: Uint8Array): number {
  let c = 0xFFFFFFFF
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xFF] ^ (c >>> 8)
  return (c ^ 0xFFFFFFFF) >>> 0
}
function zipStored(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const DOS_TIME = 0, DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1
  const parts: Uint8Array[] = [], central: Uint8Array[] = []
  let offset = 0
  for (const f of files) {
    const name = encT.encode(f.name); const crc = crc32(f.data)
    const lh = new DataView(new ArrayBuffer(30))
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true)
    lh.setUint16(8, 0, true); lh.setUint16(10, DOS_TIME, true); lh.setUint16(12, DOS_DATE, true)
    lh.setUint32(14, crc, true); lh.setUint32(18, f.data.length, true); lh.setUint32(22, f.data.length, true)
    lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true)
    parts.push(new Uint8Array(lh.buffer), name, f.data)
    const ch = new DataView(new ArrayBuffer(46))
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true)
    ch.setUint16(10, 0, true); ch.setUint16(12, DOS_TIME, true); ch.setUint16(14, DOS_DATE, true)
    ch.setUint32(16, crc, true); ch.setUint32(20, f.data.length, true); ch.setUint32(24, f.data.length, true)
    ch.setUint16(28, name.length, true); ch.setUint16(30, 0, true); ch.setUint16(32, 0, true)
    ch.setUint16(34, 0, true); ch.setUint16(36, 0, true); ch.setUint32(38, 0, true); ch.setUint32(42, offset, true)
    central.push(new Uint8Array(ch.buffer), name)
    offset += 30 + name.length + f.data.length
  }
  const cdSize = central.reduce((n, p) => n + p.length, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true); end.setUint16(4, 0, true); end.setUint16(6, 0, true)
  end.setUint16(8, files.length, true); end.setUint16(10, files.length, true)
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true); end.setUint16(20, 0, true)
  const all = [...parts, ...central, new Uint8Array(end.buffer)]
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0))
  let pos = 0; for (const p of all) { out.set(p, pos); pos += p.length }
  return out
}

function xlsxFromSheet(sheetXml: string, stylesXml: string, sheetName = 'Report'): Uint8Array {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const files = [
    { name: '[Content_Types].xml', data: encT.encode(head +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '</Types>') },
    { name: '_rels/.rels', data: encT.encode(head +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>') },
    { name: 'xl/workbook.xml', data: encT.encode(head +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      `<sheets><sheet name="${sheetName}" sheetId="1" r:id="rId1"/></sheets></workbook>`) },
    { name: 'xl/_rels/workbook.xml.rels', data: encT.encode(head +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '</Relationships>') },
    { name: 'xl/worksheets/sheet1.xml', data: encT.encode(sheetXml) },
    { name: 'xl/styles.xml',            data: encT.encode(stylesXml) },
  ]
  return zipStored(files)
}

// ═══════════════════════════════════════════════════════════════════════════
// PAYLOAD TYPES & VALIDATION
// ═══════════════════════════════════════════════════════════════════════════
interface BatchPayload {
  kind: 'process' | 'traceability' | 'consumption'
  dedup_key: string
  subject: string
  file_name: string
  summary: [string, string][]
  ops?: Op[]                                   // process + consumption use ops
  trace?: {                                    // traceability uses structured data
    date: string; saved_at: string
    checked_by: string; approved_by: string
    rows: Record<string, unknown>[]
    totals: { hs1: string; hs2: string; hs3: string; nm: string }
  }
}

const MAX_RETRIES = 3
const MAX_OPS     = 2000
const MAX_TEXT    = 2000
const XLSX_MIME   = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const env = (k: string) => (Deno.env.get(k) ?? '').trim()
const adminClient = () => createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'))
const esc = (s: unknown) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const clip = (s: unknown) => String(s ?? '').slice(0, MAX_TEXT)

function sanitize(body: Record<string, unknown>): BatchPayload {
  const kind = body.kind
  if (kind !== 'process' && kind !== 'traceability' && kind !== 'consumption')
    throw new Error('Invalid kind')
  if (!body.dedup_key) throw new Error('Missing dedup_key')

  let ops: Op[] | undefined
  let trace: BatchPayload['trace'] | undefined

  if (kind === 'traceability') {
    const t = body.trace as Record<string, unknown>
    if (!t || !Array.isArray(t.rows)) throw new Error('Missing trace data')
    trace = {
      date:        clip(t.date),
      saved_at:    clip(t.saved_at),
      checked_by:  clip(t.checked_by),
      approved_by: clip(t.approved_by),
      rows:        (t.rows as Record<string, unknown>[]).slice(0, 200),
      totals: {
        hs1: clip((t.totals as Record<string,unknown>)?.hs1),
        hs2: clip((t.totals as Record<string,unknown>)?.hs2),
        hs3: clip((t.totals as Record<string,unknown>)?.hs3),
        nm:  clip((t.totals as Record<string,unknown>)?.nm),
      },
    }
  } else {
    if (!Array.isArray(body.ops) || body.ops.length === 0 || body.ops.length > MAX_OPS)
      throw new Error('Invalid ops')
    ops = (body.ops as Record<string, unknown>[]).map((o) => {
      switch (o?.op) {
        case 'banner': case 'sub': return { op: o.op as 'banner' | 'sub', text: clip(o.text) }
        case 'blank':  return { op: 'blank' as const }
        case 'info':
          return { op: 'info' as const, pairs: (Array.isArray(o.pairs) ? o.pairs : []).slice(0, 50)
            .map((p: unknown[]) => [clip(p?.[0]), clip(p?.[1])] as [string, string]) }
        case 'title': case 'group':
          return { op: o.op as 'title' | 'group', text: clip(o.text), span: Math.min(Math.max(Number(o.span) || 4, 1), 6) }
        case 'head': case 'row':
          return { op: o.op as 'head' | 'row', cols: (Array.isArray(o.cols) ? o.cols : []).slice(0, 6).map(clip) }
        default: throw new Error(`Invalid op: ${o?.op}`)
      }
    })
  }

  return {
    kind: kind as BatchPayload['kind'],
    dedup_key: clip(body.dedup_key),
    subject:   clip(body.subject),
    file_name: clip(body.file_name),
    summary:   (Array.isArray(body.summary) ? body.summary : []).slice(0, 20)
      .map((p: unknown[]) => [clip(p?.[0]), clip(p?.[1])] as [string, string]),
    ops,
    trace,
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// XLSX BUILDER  — picks the right builder per kind
// ═══════════════════════════════════════════════════════════════════════════
function buildXlsxForPayload(p: BatchPayload): Uint8Array {
  if (p.kind === 'traceability' && p.trace) {
    const t = p.trace
    const st = new Styles()
    const sheetXml = buildTraceabilitySheet(
      t.date, t.saved_at, t.checked_by, t.approved_by, t.rows, t.totals,
    )
    return xlsxFromSheet(sheetXml, st.toXml(), 'Batch Traceability')
  }
  // process or consumption — ops-based
  const st = new Styles()
  const sheetXml = buildSheet(p.ops!, st)
  return xlsxFromSheet(sheetXml, st.toXml(), p.kind === 'process' ? 'Process Job Card' : 'Slurry Consumption')
}

// ═══════════════════════════════════════════════════════════════════════════
// BASE64 HELPERS
// ═══════════════════════════════════════════════════════════════════════════
function bytesToB64(bytes: Uint8Array): string {
  let bin = ''; const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  return btoa(bin)
}
const utf8ToB64 = (s: string) => bytesToB64(encT.encode(s))
const wrap76 = (b64: string) => b64.replace(/(.{76})/g, '$1\r\n')

// ═══════════════════════════════════════════════════════════════════════════
// GOOGLE OAUTH  (same as send-qc-email)
// ═══════════════════════════════════════════════════════════════════════════
async function getAccessToken(saJson: Record<string, string>, subject: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const b64url = (obj: unknown) =>
    btoa(JSON.stringify(obj)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  const sigInput = `${b64url({ alg: 'RS256', typ: 'JWT' })}.${b64url({
    iss: saJson.client_email, sub: subject,
    scope: 'https://www.googleapis.com/auth/gmail.send',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now, exp: now + 3600,
  })}`
  const pemBody = saJson.private_key
    .replace(/-----BEGIN PRIVATE KEY-----/, '').replace(/-----END PRIVATE KEY-----/, '').replace(/\s+/g, '')
  const der = Uint8Array.from(atob(pemBody), c => c.charCodeAt(0))
  const key = await crypto.subtle.importKey(
    'pkcs8', der.buffer, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'],
  )
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, encT.encode(sigInput))
  const jwt = `${sigInput}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }),
  })
  const data = await res.json() as { access_token?: string; error?: string }
  if (!data.access_token) throw new Error(`OAuth failed: ${data.error ?? JSON.stringify(data)}`)
  return data.access_token
}

// ═══════════════════════════════════════════════════════════════════════════
// SEND EMAIL  — same secrets as QC (QC_GMAIL_TO / QC_GMAIL_CC)
// ═══════════════════════════════════════════════════════════════════════════
const KIND_LABEL: Record<string, string> = {
  process:      'Process Job Card',
  traceability: 'Batch Traceability Records',
  consumption:  'Slurry Consumption Report',
}

async function sendEmail(p: BatchPayload): Promise<void> {
  const saB64   = env('QC_GMAIL_SERVICE_ACCOUNT_KEYS_BASE64') || env('GMAIL_SERVICE_ACCOUNT_KEYS_BASE64')
  const sender  = env('QC_GMAIL_SENDER') || env('GMAIL_SENDER')
  const toRaw   = env('QC_GMAIL_TO')
  const ccRaw   = env('QC_GMAIL_CC')
  if (!toRaw)          throw new Error('Missing QC_GMAIL_TO secret')
  if (!saB64 || !sender) throw new Error('Missing sender secrets')

  const saJson = JSON.parse(atob(saB64)) as Record<string, string>
  const accessToken = await getAccessToken(saJson, sender)

  // Build attachment
  let attachment: { name: string; mime: string; bytes: Uint8Array }
  const fname = p.file_name.toLowerCase().endsWith('.xlsx') ? p.file_name : `${p.file_name}.xlsx`
  try {
    attachment = { name: fname, mime: XLSX_MIME, bytes: buildXlsxForPayload(p) }
  } catch (e) {
    console.error('[send-batch-email] xlsx build failed:', e)
    throw e   // no CSV fallback for batch — the ops/trace data is always present
  }

  const rowsHtml = p.summary
    .map(([k, v]) => `<tr><td style="padding:2px 12px 2px 0;color:#888;">${esc(k)}</td><td style="font-weight:600;">${esc(v)}</td></tr>`)
    .join('')
  const bodyHtml = `<!DOCTYPE html><html><head><meta charset="UTF-8"></head>
<body style="font-family:Arial,sans-serif;color:#222;font-size:14px;line-height:1.6;">
  <p><strong>${esc(p.subject)}</strong></p>
  <table style="border-collapse:collapse;font-size:13px;">${rowsHtml}</table>
  <p>The full ${esc(KIND_LABEL[p.kind] ?? p.kind)} report is attached as a spreadsheet.</p>
  <p style="color:#999;font-size:11px;">Automated email from Shakti Synergetics — Batch Operator. Do not reply.</p>
</body></html>`

  const toList = toRaw.split(',').map(s => s.trim()).filter(Boolean)
  const ccList = ccRaw ? ccRaw.split(',').map(s => s.trim()).filter(Boolean) : []
  const boundary = `----=_Part_${Date.now()}`
  const rawLines = [
    `From: Shakti Synergetics <${sender}>`,
    `To: ${toList.join(', ')}`,
    ...(ccList.length ? [`Cc: ${ccList.join(', ')}`] : []),
    `Subject: =?UTF-8?B?${utf8ToB64(p.subject)}?=`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrap76(utf8ToB64(bodyHtml)),
    '',
    `--${boundary}`,
    `Content-Type: ${attachment.mime}; name="${attachment.name}"`,
    'Content-Transfer-Encoding: base64',
    `Content-Disposition: attachment; filename="${attachment.name}"`,
    '',
    wrap76(bytesToB64(attachment.bytes)),
    '',
    `--${boundary}--`,
  ]
  const rawB64 = utf8ToB64(rawLines.join('\r\n')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  const res = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/${encodeURIComponent(sender)}/messages/send`,
    { method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ raw: rawB64 }) },
  )
  const data = await res.json() as { id?: string; error?: unknown }
  if (!res.ok) throw new Error(`Gmail API error: ${JSON.stringify(data)}`)
  console.log(`[send-batch-email] Sent ${attachment.name}. Message ID:`, data.id)
}

// ═══════════════════════════════════════════════════════════════════════════
// RETRY QUEUE
// ═══════════════════════════════════════════════════════════════════════════
async function processRetryQueue(): Promise<void> {
  const sb = adminClient()
  const { data: rows, error } = await sb
    .from('batch_email_queue')
    .select('*')
    .eq('status', 'pending')
    .lte('next_retry_at', new Date().toISOString())
    .lt('retry_count', MAX_RETRIES)
    .order('created_at', { ascending: true })
    .limit(10)
  if (error) { console.error('[batch-retry] Failed to fetch queue:', error.message); return }
  if (!rows || rows.length === 0) { console.log('[batch-retry] No pending emails.'); return }
  for (const row of rows) {
    try {
      await sendEmail(sanitize(row.payload as Record<string, unknown>))
      await sb.from('batch_email_queue').update({
        status: 'sent', last_tried_at: new Date().toISOString(), error: null,
      }).eq('id', row.id)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      const newCount = (row.retry_count ?? 0) + 1
      await sb.from('batch_email_queue').update({
        status: newCount >= MAX_RETRIES ? 'failed' : 'pending',
        retry_count: newCount,
        last_tried_at: new Date().toISOString(),
        next_retry_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
        error: msg,
      }).eq('id', row.id)
      console.error(`[batch-retry] Row ${row.id} failed (attempt ${newCount}): ${msg}`)
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// MAIN HANDLER
// ═══════════════════════════════════════════════════════════════════════════
const CORS = {
  'Access-Control-Allow-Origin': '*',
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
    const payload = sanitize(body)
    const sb = adminClient()
    let claimId: number | null = null
    try {
      const { data, error } = await sb.from('batch_email_queue').insert({
        dedup_key: payload.dedup_key,
        kind:      payload.kind,
        subject:   payload.subject,
        payload,
        status:    'pending',
        next_retry_at: new Date().toISOString(),
      }).select('id').single()
      if (error) {
        if (error.code === '23505') {
          console.log('[send-batch-email] Duplicate report — already handled for', payload.dedup_key)
          return json({ ok: true, duplicate: true })
        }
        throw error
      }
      claimId = data?.id ?? null
    } catch (e) {
      console.warn('[send-batch-email] Dedup claim failed, sending without claim:', e)
    }
    try {
      await sendEmail(payload)
      if (claimId !== null) {
        await sb.from('batch_email_queue').update({
          status: 'sent', last_tried_at: new Date().toISOString(), error: null,
        }).eq('id', claimId)
      }
      return json({ ok: true })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      console.error('[send-batch-email] Send failed, leaving row pending for retry:', msg)
      if (claimId !== null) {
        await sb.from('batch_email_queue').update({
          status: 'pending', error: msg,
          next_retry_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
        }).eq('id', claimId)
      } else {
        await sb.from('batch_email_queue').upsert({
          dedup_key: payload.dedup_key, kind: payload.kind, subject: payload.subject, payload,
          status: 'pending', error: msg,
          next_retry_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
        }, { onConflict: 'dedup_key' })
      }
      return json({ ok: false, queued: true, error: msg })
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.error('[send-batch-email] Unexpected error:', msg)
    return json({ error: msg }, 500)
  }
})
