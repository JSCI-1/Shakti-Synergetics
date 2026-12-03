/**
 * Generates three sample xlsx files for the Batch Operator email reports:
 *   1. Batch_ProcessJobCard_2026-11-28.xlsx
 *   2. Batch_Traceability_2026-11-28.xlsx
 *   3. Batch_SlurryConsumption_2026-11-28.xlsx
 *
 * Uses the exact same dependency-free xlsx writer as send-qc-email/index.ts
 * (ported to plain JS so it runs with node directly).
 *
 * Run:  node make-batch-samples.mjs
 */

import { writeFileSync } from 'fs'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'

const __dir = dirname(fileURLToPath(import.meta.url))

// ═══════════════════════════════════════════════════════════════════════════
// XLSX WRITER  (port of the TypeScript writer in send-qc-email/index.ts)
// ═══════════════════════════════════════════════════════════════════════════
const enc = new TextEncoder()

function xml(s) {
  return String(s ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}
const colLetter = i => String.fromCharCode(65 + i)
const lineCount = (text, width) =>
  Math.max(1, ...String(text ?? '').split('\n').map(t => Math.ceil(t.length / (width * 0.95))))

const WIDTHS = [48, 36, 20, 20, 18, 18]
const GRID_COLS = WIDTHS.length

const COLOR = {
  dark: 'FF1A1A1A', gold: 'FFF0C890', orange: 'FFB85C2C', head: 'FFF5F0EA',
  soft: 'FFFDF8F4', group: 'FFFDF3EE', line: 'FFD8D0C8', headText: 'FF444444',
  passText: 'FF1B7F3B', passFill: 'FFE6F4EA', failText: 'FFC0392B', failFill: 'FFFDE8E8',
  warnText: 'FFB36B00', warnFill: 'FFFFF3D6',
}

class Styles {
  fonts   = ['<font><sz val="11"/><color rgb="FF000000"/><name val="Calibri"/><family val="2"/></font>']
  fills   = ['<fill><patternFill patternType="none"/></fill>','<fill><patternFill patternType="gray125"/></fill>']
  borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>']
  xfs     = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>']
  cache   = new Map()

  idx(list, item) { const i = list.indexOf(item); if (i >= 0) return i; list.push(item); return list.length - 1 }

  get(s) {
    const key = JSON.stringify(s)
    const hit = this.cache.get(key); if (hit !== undefined) return hit
    const font = `<font>${s.bold ? '<b/>' : ''}<sz val="${s.size ?? 11}"/><color rgb="FF000000"/><name val="Calibri"/><family val="2"/></font>`
    const fill = this.fills[0]
    const edge = n => `<${n} style="thin"><color rgb="FF000000"/></${n}>`
    const border = s.border === 'thin'
      ? `<border>${edge('left')}${edge('right')}${edge('top')}${edge('bottom')}<diagonal/></border>`
      : s.border === 'bottomMedium'
        ? `<border><left/><right/><top/><bottom style="medium"><color rgb="FF000000"/></bottom><diagonal/></border>`
        : this.borders[0]
    const fontId = this.idx(this.fonts, font)
    const fillId = this.idx(this.fills, fill)
    const borderId = this.idx(this.borders, border)
    const align = `<alignment${s.h ? ` horizontal="${s.h}"` : ''} vertical="${s.v ?? 'center'}"${s.wrap ? ' wrapText="1"' : ''}${s.indent ? ` indent="${s.indent}"` : ''}/>`
    const xf = `<xf numFmtId="0" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${align}</xf>`
    const id = this.idx(this.xfs, xf); this.cache.set(key, id); return id
  }

  toXml() {
    const list = (tag, items) => `<${tag} count="${items.length}">${items.join('')}</${tag}>`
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
function cellXml(ref, value, style) {
  const v = value === null || value === undefined ? '' : String(value)
  if (v === '') return `<c r="${ref}" s="${style}"/>`
  if (NUMERIC.test(v)) return `<c r="${ref}" s="${style}"><v>${v}</v></c>`
  return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`
}

function buildSheet(ops, st) {
  const rows = [], merges = []
  let r = 0
  const pushRow = (cells, height) => { r += 1; rows.push(`<row r="${r}" ht="${height}" customHeight="1">${cells.join('')}</row>`); return r }
  const rowHeight = vals => Math.max(18, Math.max(1, ...vals.map((v, i) => lineCount(v, WIDTHS[i] ?? 18))) * 15 + 4)
  const spanRow = (text, span, style, first, height) => {
    const n = Math.min(Math.max(span, 1), GRID_COLS)
    const cells = []
    const rowNo = r + 1
    for (let i = 0; i < n; i++) cells.push(cellXml(`${colLetter(i)}${rowNo}`, i === 0 ? text : '', i === 0 ? first : style))
    pushRow(cells, height)
    if (n > 1) merges.push(`A${rowNo}:${colLetter(n - 1)}${rowNo}`)
  }

  for (const o of ops) {
    switch (o.op) {
      case 'banner': {
        const s = st.get({ fill: COLOR.dark })
        const f = st.get({ bold: true, size: 15, color: COLOR.gold, fill: COLOR.dark, h: 'left', indent: 1 })
        spanRow(o.text, GRID_COLS, s, f, 30); break
      }
      case 'sub': {
        const s = st.get({ border: 'bottomMedium' })
        const f = st.get({ bold: true, size: 12, color: COLOR.orange, border: 'bottomMedium', h: 'left', indent: 1 })
        spanRow(o.text, GRID_COLS, s, f, 22); break
      }
      case 'blank': pushRow([], 10); break
      case 'info':
        for (const [k, val] of o.pairs) {
          const a = st.get({ bold: true, fill: COLOR.head, border: 'thin', wrap: true, h: 'left', indent: 1 })
          const b = st.get({ border: 'thin', wrap: true, h: 'left', indent: 1 })
          const rowNo = r + 1
          pushRow([cellXml(`A${rowNo}`, k, a), cellXml(`B${rowNo}`, val, b)], rowHeight([k, val]))
        }
        break
      case 'title': {
        const s = st.get({ fill: COLOR.soft, border: 'thin' })
        const f = st.get({ bold: true, size: 12, color: COLOR.orange, fill: COLOR.soft, border: 'thin', h: 'left', indent: 1 })
        spanRow(o.text, o.span ?? 4, s, f, 24); break
      }
      case 'group': {
        const s = st.get({ fill: COLOR.group, border: 'thin' })
        const f = st.get({ bold: true, color: COLOR.orange, fill: COLOR.group, border: 'thin', h: 'left', indent: 1 })
        spanRow(o.text, o.span ?? 4, s, f, 20); break
      }
      case 'head': {
        const rowNo = r + 1
        const cells = o.cols.slice(0, GRID_COLS).map((c, i) =>
          cellXml(`${colLetter(i)}${rowNo}`, c, st.get({
            bold: true, color: COLOR.headText, fill: COLOR.head, border: 'thin', wrap: true,
            h: i < 2 ? 'left' : 'center', indent: i < 2 ? 1 : 0,
          })))
        pushRow(cells, rowHeight(o.cols)); break
      }
      case 'row': {
        const rowNo = r + 1
        const cells = o.cols.slice(0, GRID_COLS).map((c, i) => {
          const t = String(c ?? '')
          const base = { border: 'thin', wrap: true, h: i < 2 ? 'left' : 'center', indent: i < 2 ? 1 : 0 }
          return cellXml(`${colLetter(i)}${rowNo}`, c, st.get(base))
        })
        pushRow(cells, rowHeight(o.cols)); break
      }
    }
  }

  const cols = WIDTHS.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' +
    `<dimension ref="A1:${colLetter(GRID_COLS - 1)}${Math.max(r, 1)}"/>` +
    '<sheetViews><sheetView showGridLines="1" workbookViewId="0"/></sheetViews>' +
    '<sheetFormatPr defaultRowHeight="15"/>' +
    `<cols>${cols}</cols>` +
    `<sheetData>${rows.join('')}</sheetData>` +
    (merges.length ? `<mergeCells count="${merges.length}">${merges.map(m => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : '') +
    '<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>' +
    '<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>' +
    '</worksheet>'
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(data) {
  let c = 0xFFFFFFFF
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xFF] ^ (c >>> 8)
  return (c ^ 0xFFFFFFFF) >>> 0
}

function zipStored(files) {
  const DOS_TIME = 0, DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1
  const parts = [], central = []
  let offset = 0
  for (const f of files) {
    const name = enc.encode(f.name)
    const crc = crc32(f.data)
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

function buildXlsx(ops) {
  const styles = new Styles()
  const sheet  = buildSheet(ops, styles)
  const head   = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const files  = [
    { name: '[Content_Types].xml', data: enc.encode(head +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        '</Types>') },
    { name: '_rels/.rels', data: enc.encode(head +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        '</Relationships>') },
    { name: 'xl/workbook.xml', data: enc.encode(head +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        '<sheets><sheet name="Report" sheetId="1" r:id="rId1"/></sheets>' +
        '</workbook>') },
    { name: 'xl/_rels/workbook.xml.rels', data: enc.encode(head +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
        '</Relationships>') },
    { name: 'xl/worksheets/sheet1.xml', data: enc.encode(sheet) },
    { name: 'xl/styles.xml',            data: enc.encode(styles.toXml()) },
  ]
  return zipStored(files)
}

// ═══════════════════════════════════════════════════════════════════════════
// OP BUILDERS  — one per tab
// ═══════════════════════════════════════════════════════════════════════════

// ── TAB 1: Process Job Card ─────────────────────────────────────────────────
function buildProcessJobCard() {
  const ops = []

  // Banner
  ops.push({ op: 'banner', text: 'Shakti Synergetics — Batch Operator' })
  ops.push({ op: 'sub',    text: 'Process Job Card' })
  ops.push({ op: 'blank' })

  // Header info
  ops.push({ op: 'info', pairs: [
    ['Date',          '28-Nov-2026'],
    ['Shift',         'Day'],
    ['Operator',      'Bagul Tushar Ashok'],
    ['Supervisor',    'Rajesh Sharma'],
    ['Manager',       'Sunil Patil'],
    ['Saved At',      '28-Nov-2026, 07:42 PM'],
  ]})
  ops.push({ op: 'blank' })

  // ── Batch 1
  ops.push({ op: 'title', text: 'Batch 1', span: 6 })
  ops.push({ op: 'info', pairs: [
    ['Batch No.',     '4433'],
    ['Tank',          'HST 1st — 8 MT'],
    ['Completed At',  '03:45 PM'],
    ['First Input At','02:10 PM'],
    ['Last Input At', '03:40 PM'],
  ]})
  ops.push({ op: 'head',  cols: ['Input Name', 'Origin', 'Batch No.', 'Qty (kg)', 'Timestamp'] })
  ops.push({ op: 'row',   cols: ['WATER',             'Nashik',  '—',    '800', '02:10 PM'] })
  ops.push({ op: 'row',   cols: ['Crude Sulphur',      'Gujarat', 'B-201','200', '02:35 PM'] })
  ops.push({ op: 'row',   cols: ['Gujmol DN Liquid',   '—',       '—',     '25', '03:40 PM'] })
  ops.push({ op: 'row',   cols: ['China Clay',         'Nashik',  'CC-10', '30', '03:15 PM'] })
  ops.push({ op: 'blank' })

  // ── Batch 2
  ops.push({ op: 'title', text: 'Batch 2', span: 6 })
  ops.push({ op: 'info', pairs: [
    ['Batch No.',     '4434'],
    ['Tank',          '2nd Attrition Mill — 1.2 MT'],
    ['Completed At',  '06:20 PM'],
    ['First Input At','04:30 PM'],
    ['Last Input At', '06:15 PM'],
  ]})
  ops.push({ op: 'head',  cols: ['Input Name', 'Origin', 'Batch No.', 'Qty (kg)', 'Timestamp'] })
  ops.push({ op: 'row',   cols: ['WATER',             'Nashik',  '—',    '600', '04:30 PM'] })
  ops.push({ op: 'row',   cols: ['Crude Sulphur',      'Gujarat', 'B-202','180', '05:10 PM'] })
  ops.push({ op: 'row',   cols: ['China Clay',         'Nashik',  'CC-11', '30', '06:00 PM'] })
  ops.push({ op: 'row',   cols: ['Defoamer',           '—',       '—',     '10', '06:15 PM'] })
  ops.push({ op: 'blank' })

  // ── Batch 3
  ops.push({ op: 'title', text: 'Batch 3', span: 6 })
  ops.push({ op: 'info', pairs: [
    ['Batch No.',     '4435'],
    ['Tank',          'HST 2nd — 6 MT'],
    ['Completed At',  '10:05 PM'],
    ['First Input At','08:00 PM'],
    ['Last Input At', '10:00 PM'],
  ]})
  ops.push({ op: 'head',  cols: ['Input Name', 'Origin', 'Batch No.', 'Qty (kg)', 'Timestamp'] })
  ops.push({ op: 'row',   cols: ['WATER',             'Nashik',  '—',    '700', '08:00 PM'] })
  ops.push({ op: 'row',   cols: ['Crude Sulphur',      'Gujarat', 'B-203','190', '09:00 PM'] })
  ops.push({ op: 'row',   cols: ['Ligno Sulphonate',   'MP',      'L-55',  '15', '09:40 PM'] })
  ops.push({ op: 'row',   cols: ['Defoamer',           '—',       '—',      '8', '10:00 PM'] })
  ops.push({ op: 'blank' })

  return ops
}

// ── TAB 2: Batch Traceability Records ───────────────────────────────────────
function buildTraceability() {
  const ops = []

  ops.push({ op: 'banner', text: 'Shakti Synergetics — Batch Operator' })
  ops.push({ op: 'sub',    text: 'Batch Traceability Records' })
  ops.push({ op: 'blank' })

  ops.push({ op: 'info', pairs: [
    ['Date',     '28-Nov-2026'],
    ['Saved At', '28-Nov-2026, 08:15 PM'],
  ]})
  ops.push({ op: 'blank' })

  // ── Batch Charge In + High Speed Mixing
  ops.push({ op: 'title', text: 'Batch Charge In  &  High Speed Mixing', span: 6 })
  ops.push({ op: 'head',  cols: ['Batch No.', 'Charge In Tank', 'Charge Start', 'Charge Stop', 'HS Tank', 'HS Stop'] })
  ops.push({ op: 'row',   cols: ['4433', 'HST 1st — 8 MT',          '02:00 PM', '02:30 PM', 'HS-1 (6000)', '03:45 PM'] })
  ops.push({ op: 'row',   cols: ['4434', '2nd Attrition Mill — 1.2 MT', '04:30 PM', '05:00 PM', 'HS-3 (6000)', '06:20 PM'] })
  ops.push({ op: 'row',   cols: ['4435', 'HST 2nd — 6 MT',          '08:00 PM', '08:35 PM', 'HS-2 (4000)', '10:05 PM'] })
  ops.push({ op: 'blank' })

  // ── Transfer + Storage
  ops.push({ op: 'title', text: 'Transfer HS → LS  &  Storage', span: 6 })
  ops.push({ op: 'head',  cols: ['Batch No.', 'Transfer Tank', 'Transfer Start', 'Transfer Stop', '1st Storage Start', '1st Storage Stop'] })
  ops.push({ op: 'row',   cols: ['4433', 'LST 1', '03:50 PM', '04:10 PM', '04:15 PM', '05:30 PM'] })
  ops.push({ op: 'row',   cols: ['4434', 'LST 2', '06:25 PM', '06:40 PM', '06:45 PM', '07:50 PM'] })
  ops.push({ op: 'row',   cols: ['4435', 'LST 1/2', '10:10 PM', '10:25 PM', '10:30 PM', '11:45 PM'] })
  ops.push({ op: 'blank' })

  // ── Finish Slurry
  ops.push({ op: 'title', text: 'Finish Slurry', span: 6 })
  ops.push({ op: 'head',  cols: ['Batch No.', 'Finish Tank', 'Finish Start', 'Finish Stop', '2nd Storage Start', '2nd Storage Stop'] })
  ops.push({ op: 'row',   cols: ['4433', 'HS-2 (4000)', '05:35 PM', '06:00 PM', '—', '—'] })
  ops.push({ op: 'row',   cols: ['4434', 'HS-1 (6000)', '07:55 PM', '08:20 PM', '—', '—'] })
  ops.push({ op: 'row',   cols: ['4435', 'HS-3 (6000)', '11:50 PM', '12:10 AM', '—', '—'] })
  ops.push({ op: 'blank' })

  // ── Total Running Hours
  ops.push({ op: 'title', text: 'Total Running Hours', span: 2 })
  ops.push({ op: 'head',  cols: ['Tank', 'Total Hours'] })
  ops.push({ op: 'row',   cols: ['HS-1 (6000 Lt.)', '1:45'] })
  ops.push({ op: 'row',   cols: ['HS-2 (4000 Lt.)', '1:10'] })
  ops.push({ op: 'row',   cols: ['HS-3 (6000 Lt.)', '1:55'] })
  ops.push({ op: 'row',   cols: ['NM (2000 Lt.)',    '—']    })
  ops.push({ op: 'blank' })

  return ops
}

// ── TAB 3: Slurry Consumption Report ────────────────────────────────────────
function buildSlurryConsumption() {
  const ops = []

  ops.push({ op: 'banner', text: 'Shakti Synergetics — Batch Operator' })
  ops.push({ op: 'sub',    text: 'Slurry Consumption Report' })
  ops.push({ op: 'blank' })

  ops.push({ op: 'info', pairs: [
    ['Date',                        '28-Nov-2026'],
    ['Saved At',                    '28-Nov-2026, 08:30 PM'],
  ]})
  ops.push({ op: 'blank' })

  ops.push({ op: 'title', text: 'Daily Entry', span: 2 })
  ops.push({ op: 'head',  cols: ['Field', 'Value'] })
  ops.push({ op: 'row',   cols: ['Slurry (Solid) Opening Balance (MT)',  '120'] })
  ops.push({ op: 'row',   cols: ['Total Weight of Batches (MT)',          '18'] })
  ops.push({ op: 'row',   cols: ['Slurry (Solid) Closing Balance (MT)',  '104'] })
  ops.push({ op: 'row',   cols: ['Slurry Consumed (MT)',                  '16'] })
  ops.push({ op: 'row',   cols: ['Production (MT)',                       '15'] })
  ops.push({ op: 'row',   cols: ['Difference (Consumed − Production)',    '+1'] })
  ops.push({ op: 'row',   cols: ['Cumulative Difference (MT)',            '+3'] })
  ops.push({ op: 'blank' })

  ops.push({ op: 'title', text: 'Authorisation', span: 2 })
  ops.push({ op: 'head',  cols: ['Role', 'Name'] })
  ops.push({ op: 'row',   cols: ['Prepared By',  'Bagul Tushar Ashok'] })
  ops.push({ op: 'row',   cols: ['QC Lab',        'Chavan Janardan'] })
  ops.push({ op: 'row',   cols: ['Store Dept.',   'Mahesh Kulkarni'] })
  ops.push({ op: 'row',   cols: ['Sanction By',   'Rajesh Sharma'] })
  ops.push({ op: 'row',   cols: ['Approved By',   'Sunil Patil'] })
  ops.push({ op: 'row',   cols: ['Timestamp',     '28-Nov-2026, 08:30 PM'] })
  ops.push({ op: 'blank' })

  return ops
}

// ═══════════════════════════════════════════════════════════════════════════
// WRITE FILES
// ═══════════════════════════════════════════════════════════════════════════
const files = [
  { name: 'sample-Batch_ProcessJobCard_2026-11-28.xlsx',   ops: buildProcessJobCard() },
  { name: 'sample-Batch_Traceability_2026-11-28.xlsx',     ops: buildTraceability()   },
  { name: 'sample-Batch_SlurryConsumption_2026-11-28.xlsx',ops: buildSlurryConsumption() },
]

for (const f of files) {
  const bytes = buildXlsx(f.ops)
  const path  = join(__dir, f.name)
  writeFileSync(path, bytes)
  console.log(`✓  ${f.name}  (${bytes.length} bytes)`)
}
