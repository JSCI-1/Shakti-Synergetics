/**
 * send-qc-email — Supabase Edge Function
 *
 * Emails a Quality Control report (Raw Material / In-Process / Finished Goods)
 * as an .xlsx attachment (black and white, with cell borders and gridlines) when the chemist presses the final Save button.
 *
 * The website builds the report as a list of "ops" (see the XLSX WRITER section below) from the saved
 * record, so every grade / material / test dropdown produces its own layout.
 * This function only renders that list to .xlsx and sends it — it contains no
 * QC business rules.
 *
 * Two modes:
 *   1. Normal call  { kind, dedup_key, subject, file_name, summary, overall, ops }
 *        → claim dedup_key in qc_email_queue (identical report is never sent twice)
 *        → build .xlsx (falls back to CSV if the .xlsx build ever fails)
 *        → send through the Gmail API
 *        → on failure leave the row pending for the cron retry
 *   2. Retry call   { _retry: true }
 *        → resend pending rows from qc_email_queue (up to 3 attempts)
 *
 * Supabase secrets:
 *   QC_GMAIL_TO   (required) — QC recipient list, comma-separated; separate from the dryer's GMAIL_TO
 *   QC_GMAIL_CC   (optional) — QC CC list, comma-separated
 *   QC_GMAIL_SENDER / QC_GMAIL_SERVICE_ACCOUNT_KEYS_BASE64 (optional) — only if QC
 *     sends from a different Gmail account; when not set, the dryer's
 *     GMAIL_SENDER / GMAIL_SERVICE_ACCOUNT_KEYS_BASE64 are used.
 *
 * Single self-contained file (so it can be pasted straight into the Supabase dashboard editor).
 *
 * Own queue table: public.qc_email_queue (migration 057) — the dryer's email_queue
 * and its retry job are not used or modified.
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// ═════════════════════════════════════════════════════════════════════════════
// XLSX WRITER START
// Dependency-free .xlsx writer. The website sends a list of "ops" (banner, info
// block, title bar, table header, rows, overall badge …) and this turns them into
// a styled .xlsx with a fixed 6-column grid so every column is wide enough to
// read. Only standard JS APIs are used (no npm packages). An .xlsx is a ZIP of XML
// parts; the ZIP is written with the "stored" (no compression) method, which every
// spreadsheet app reads.
// ═════════════════════════════════════════════════════════════════════════════
export type Op =
  | { op: 'banner'; text: string }
  | { op: 'sub'; text: string }
  | { op: 'blank' }
  | { op: 'info'; pairs: [string, string][] }
  | { op: 'title'; text: string; span?: number }
  | { op: 'head'; cols: string[] }
  | { op: 'group'; text: string; span?: number }
  | { op: 'row'; cols: (string | number)[] }
  | { op: 'overall'; status: string }

// ── Layout (matches the approved sample reports) ─────────────────────────────
const WIDTHS = [48, 36, 20, 20, 18, 18]
const GRID_COLS = WIDTHS.length

const COLOR = {
  dark: 'FF1A1A1A', gold: 'FFF0C890', orange: 'FFB85C2C', head: 'FFF5F0EA',
  soft: 'FFFDF8F4', group: 'FFFDF3EE', line: 'FFD8D0C8', headText: 'FF444444',
  passText: 'FF1B7F3B', passFill: 'FFE6F4EA', failText: 'FFC0392B', failFill: 'FFFDE8E8',
  warnText: 'FFB36B00', warnFill: 'FFFFF3D6',
}

// ── helpers ──────────────────────────────────────────────────────────────────
const enc = new TextEncoder()

// Remove characters that are illegal in XML 1.0, then escape the five specials.
function xml(s: unknown): string {
  return String(s ?? '')
    // deno-lint-ignore no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function colLetter(i: number): string { return String.fromCharCode(65 + i) }   // grid is A..F only

function lineCount(text: unknown, width: number): number {
  return Math.max(1, ...String(text ?? '').split('\n').map(t => Math.ceil(t.length / (width * 0.95))))
}

// ── style registry (dedupes fonts / fills / borders / cell formats) ──────────
interface Style {
  bold?: boolean; size?: number; color?: string; fill?: string
  border?: 'thin' | 'bottomMedium'
  h?: 'left' | 'center' | 'right'; v?: 'center' | 'top'; wrap?: boolean; indent?: number
}

class Styles {
  fonts: string[] = ['<font><sz val="11"/><color rgb="FF000000"/><name val="Calibri"/><family val="2"/></font>']
  fills: string[] = [
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
  ]
  borders: string[] = ['<border><left/><right/><top/><bottom/><diagonal/></border>']
  xfs: string[] = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>']
  private cache = new Map<string, number>()

  private idx(list: string[], item: string): number {
    const i = list.indexOf(item)
    if (i >= 0) return i
    list.push(item)
    return list.length - 1
  }

  get(s: Style): number {
    const key = JSON.stringify(s)
    const hit = this.cache.get(key)
    if (hit !== undefined) return hit

    const font = `<font>${s.bold ? '<b/>' : ''}<sz val="${s.size ?? 11}"/><color rgb="FF000000"/><name val="Calibri"/><family val="2"/></font>`
    // No colours in the report: every cell is unfilled and all text is black
    // (s.fill / s.color are ignored). Headings and PASS/FAIL stay bold.
    const fill = this.fills[0]
    const edge = (n: string) => `<${n} style="thin"><color rgb="FF000000"/></${n}>`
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
    const id = this.idx(this.xfs, xf)
    this.cache.set(key, id)
    return id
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

// ── sheet builder ────────────────────────────────────────────────────────────
const NUMERIC = /^-?(0|[1-9]\d{0,14})(\.\d{1,10})?$/

function cellXml(ref: string, value: unknown, style: number): string {
  const v = value === null || value === undefined ? '' : String(value)
  if (v === '') return `<c r="${ref}" s="${style}"/>`
  if (NUMERIC.test(v)) return `<c r="${ref}" s="${style}"><v>${v}</v></c>`
  return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`
}

function buildSheet(ops: Op[], st: Styles): string {
  const rows: string[] = []
  const merges: string[] = []
  let r = 0

  const pushRow = (cells: string[], height: number) => {
    r += 1
    rows.push(`<row r="${r}" ht="${height}" customHeight="1">${cells.join('')}</row>`)
    return r
  }
  const rowHeight = (vals: unknown[]) =>
    Math.max(18, Math.max(1, ...vals.map((v, i) => lineCount(v, WIDTHS[i] ?? 18))) * 15 + 4)

  // A row whose first cell is merged across `span` columns; every spanned cell gets the style
  const spanRow = (text: string, span: number, style: number, first: number, height: number) => {
    const n = Math.min(Math.max(span, 1), GRID_COLS)
    const cells: string[] = []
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
        spanRow(o.text, GRID_COLS, s, f, 30)
        break
      }
      case 'sub': {
        const s = st.get({ border: 'bottomMedium' })
        const f = st.get({ bold: true, size: 12, color: COLOR.orange, border: 'bottomMedium', h: 'left', indent: 1 })
        spanRow(o.text, GRID_COLS, s, f, 22)
        break
      }
      case 'blank':
        pushRow([], 10)
        break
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
        spanRow(o.text, o.span ?? 4, s, f, 24)
        break
      }
      case 'group': {
        const s = st.get({ fill: COLOR.group, border: 'thin' })
        const f = st.get({ bold: true, color: COLOR.orange, fill: COLOR.group, border: 'thin', h: 'left', indent: 1 })
        spanRow(o.text, o.span ?? 4, s, f, 20)
        break
      }
      case 'head': {
        const rowNo = r + 1
        const cells = o.cols.slice(0, GRID_COLS).map((c, i) =>
          cellXml(`${colLetter(i)}${rowNo}`, c, st.get({
            bold: true, color: COLOR.headText, fill: COLOR.head, border: 'thin', wrap: true,
            h: i < 2 ? 'left' : 'center', indent: i < 2 ? 1 : 0,
          })))
        pushRow(cells, rowHeight(o.cols))
        break
      }
      case 'row': {
        const rowNo = r + 1
        const cells = o.cols.slice(0, GRID_COLS).map((c, i) => {
          const t = String(c ?? '')
          const base: Style = { border: 'thin', wrap: true, h: i < 2 ? 'left' : 'center', indent: i < 2 ? 1 : 0 }
          if (/^(PASS|Pass)$/.test(t)) Object.assign(base, { bold: true, color: COLOR.passText, fill: COLOR.passFill })
          else if (/^(FAIL|Fail)$/.test(t)) Object.assign(base, { bold: true, color: COLOR.failText, fill: COLOR.failFill })
          return cellXml(`${colLetter(i)}${rowNo}`, c, st.get(base))
        })
        pushRow(cells, rowHeight(o.cols))
        break
      }
      case 'overall': {
        if (!o.status) break
        const rowNo = r + 1
        const [color, fill] =
          o.status === 'PASS' ? [COLOR.passText, COLOR.passFill]
          : o.status === 'FAIL' ? [COLOR.failText, COLOR.failFill]
          : [COLOR.warnText, COLOR.warnFill]
        const a = st.get({ bold: true, size: 12, color: COLOR.orange, h: 'right', indent: 1 })
        const b = st.get({ bold: true, size: 12, color, fill, border: 'thin', h: 'center' })
        pushRow([cellXml(`A${rowNo}`, 'Overall Result', a), cellXml(`B${rowNo}`, o.status, b)], 26)
        pushRow([], 10)
        break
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

// ── ZIP (stored) ─────────────────────────────────────────────────────────────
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
  const DOS_TIME = 0
  const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1
  const parts: Uint8Array[] = []
  const central: Uint8Array[] = []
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
  let pos = 0
  for (const p of all) { out.set(p, pos); pos += p.length }
  return out
}

// ── public API ───────────────────────────────────────────────────────────────

/** Build the styled .xlsx file (as bytes) from the report ops. */
export function buildXlsx(ops: Op[]): Uint8Array {
  const styles = new Styles()
  const sheet = buildSheet(ops, styles)
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const files = [
    {
      name: '[Content_Types].xml',
      data: enc.encode(head +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        '</Types>'),
    },
    {
      name: '_rels/.rels',
      data: enc.encode(head +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        '</Relationships>'),
    },
    {
      name: 'xl/workbook.xml',
      data: enc.encode(head +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        '<sheets><sheet name="Report" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: enc.encode(head +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
        '</Relationships>'),
    },
    { name: 'xl/styles.xml', data: enc.encode(styles.toXml()) },
    { name: 'xl/worksheets/sheet1.xml', data: enc.encode(sheet) },
  ]
  return zipStored(files)
}

/** Plain-text CSV rendering of the same report (used only if building the .xlsx ever fails). */
export function opsToCsv(ops: Op[]): string {
  const q = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v)
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const lines: string[] = []
  for (const o of ops) {
    switch (o.op) {
      case 'banner': case 'sub': case 'title': case 'group': lines.push(q(o.text)); break
      case 'blank': lines.push(''); break
      case 'info': o.pairs.forEach(([k, v]) => lines.push([k, v].map(q).join(','))); break
      case 'head': case 'row': lines.push(o.cols.map(q).join(',')); break
      case 'overall': if (o.status) { lines.push(['Overall Result', o.status].map(q).join(',')); lines.push('') } break
    }
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n'
}
// ═════════════════════════════════════════════════════════════════════════════
// XLSX WRITER END
// ═════════════════════════════════════════════════════════════════════════════


const MAX_RETRIES = 3
const MAX_OPS = 1500
const MAX_TEXT = 2000
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

const env = (k: string) => (Deno.env.get(k) ?? '').trim()
const adminClient = () => createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'))

const esc = (s: unknown) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// ── Payload validation (the caller is a browser, so treat it as untrusted) ───
interface QcPayload {
  kind: 'rm' | 'ip' | 'fg'
  dedup_key: string
  subject: string
  file_name: string
  summary: [string, string][]
  overall: string
  ops: Op[]
}

const clip = (s: unknown) => String(s ?? '').slice(0, MAX_TEXT)

function sanitize(body: Record<string, unknown>): QcPayload {
  const kind = body.kind
  if (kind !== 'rm' && kind !== 'ip' && kind !== 'fg') throw new Error('Invalid kind')
  if (!Array.isArray(body.ops) || body.ops.length === 0 || body.ops.length > MAX_OPS) throw new Error('Invalid ops')

  const ops: Op[] = (body.ops as Record<string, unknown>[]).map((o) => {
    switch (o?.op) {
      case 'banner': case 'sub': return { op: o.op, text: clip(o.text) } as Op
      case 'blank': return { op: 'blank' }
      case 'info':
        return { op: 'info', pairs: (Array.isArray(o.pairs) ? o.pairs : []).slice(0, 50).map((p: unknown[]) => [clip(p?.[0]), clip(p?.[1])] as [string, string]) }
      case 'title': case 'group':
        return { op: o.op, text: clip(o.text), span: Math.min(Math.max(Number(o.span) || 4, 1), 6) } as Op
      case 'head': case 'row':
        return { op: o.op, cols: (Array.isArray(o.cols) ? o.cols : []).slice(0, 6).map(clip) } as Op
      case 'overall': return { op: 'overall', status: clip(o.status) }
      default: throw new Error('Invalid op')
    }
  })

  return {
    kind,
    dedup_key: clip(body.dedup_key).slice(0, 300),
    subject: clip(body.subject).replace(/[\r\n]+/g, ' ').slice(0, 250),
    file_name: clip(body.file_name).replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'QC_Report.xlsx',
    summary: (Array.isArray(body.summary) ? body.summary : []).slice(0, 20).map((p: unknown[]) => [clip(p?.[0]), clip(p?.[1])] as [string, string]),
    overall: clip(body.overall),
    ops,
  }
}

// ── Base64 helpers ───────────────────────────────────────────────────────────
function bytesToB64(bytes: Uint8Array): string {
  let bin = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  return btoa(bin)
}
const utf8ToB64 = (s: string) => bytesToB64(new TextEncoder().encode(s))
const wrap76 = (b64: string) => b64.replace(/(.{76})/g, '$1\r\n')

// ── Google OAuth (service account with domain-wide delegation) ───────────────
async function getAccessToken(saJson: Record<string, string>, subject: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const b64url = (obj: unknown) =>
    btoa(JSON.stringify(obj)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

  const sigInput = `${b64url({ alg: 'RS256', typ: 'JWT' })}.${b64url({
    iss: saJson.client_email,
    sub: subject,
    scope: 'https://www.googleapis.com/auth/gmail.send',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now, exp: now + 3600,
  })}`

  const pemBody = saJson.private_key
    .replace(/-----BEGIN PRIVATE KEY-----/, '')
    .replace(/-----END PRIVATE KEY-----/, '')
    .replace(/\s+/g, '')
  const der = Uint8Array.from(atob(pemBody), (c) => c.charCodeAt(0))
  const key = await crypto.subtle.importKey(
    'pkcs8', der.buffer,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false, ['sign'],
  )
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(sigInput))
  const jwt = `${sigInput}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }),
  })
  const data = await res.json() as { access_token?: string; error?: string }
  if (!data.access_token) throw new Error(`OAuth failed: ${data.error ?? JSON.stringify(data)}`)
  return data.access_token
}

// ── Send via Gmail API ───────────────────────────────────────────────────────
async function sendEmail(p: QcPayload): Promise<void> {
  // Recipients are QC-only (never the dryer's list). Sender + service account
  // use the QC secrets when set, otherwise the same ones as the dryer email.
  const saB64 = env('QC_GMAIL_SERVICE_ACCOUNT_KEYS_BASE64') || env('GMAIL_SERVICE_ACCOUNT_KEYS_BASE64')
  const sender = env('QC_GMAIL_SENDER') || env('GMAIL_SENDER')
  const toRaw = env('QC_GMAIL_TO')
  const ccRaw = env('QC_GMAIL_CC')
  if (!toRaw) throw new Error('Missing QC_GMAIL_TO secret (QC recipient list)')
  if (!saB64 || !sender) throw new Error('Missing sender secrets (QC_GMAIL_* or GMAIL_SERVICE_ACCOUNT_KEYS_BASE64 / GMAIL_SENDER)')

  const saJson = JSON.parse(atob(saB64)) as Record<string, string>
  const accessToken = await getAccessToken(saJson, sender)

  // Attachment: styled .xlsx; if building it ever fails, send a CSV so the email still goes out.
  let attachment: { name: string; mime: string; bytes: Uint8Array }
  try {
    const name = p.file_name.toLowerCase().endsWith('.xlsx') ? p.file_name : `${p.file_name}.xlsx`
    attachment = { name, mime: XLSX_MIME, bytes: buildXlsx(p.ops) }
  } catch (e) {
    console.error('[send-qc-email] xlsx build failed, falling back to CSV:', e)
    attachment = {
      name: p.file_name.replace(/\.xlsx$/i, '') + '.csv',
      mime: 'text/csv; charset=UTF-8',
      bytes: new TextEncoder().encode(opsToCsv(p.ops)),
    }
  }

  const rowsHtml = p.summary
    .map(([k, v]) => `<tr><td style="padding:2px 12px 2px 0;color:#888;">${esc(k)}</td><td style="font-weight:600;">${esc(v)}</td></tr>`)
    .join('')
  const overallColor = p.overall === 'PASS' ? '#1b7f3b' : p.overall === 'FAIL' ? '#c0392b' : '#b36b00'
  const bodyHtml = `<!DOCTYPE html><html><head><meta charset="UTF-8"></head>
<body style="font-family:Arial,sans-serif;color:#222;font-size:14px;line-height:1.6;">
  <p><strong>${esc(p.subject)}</strong></p>
  <table style="border-collapse:collapse;font-size:13px;">${rowsHtml}${p.overall ? `<tr><td style="padding:2px 12px 2px 0;color:#888;">Overall Result</td><td style="font-weight:700;color:${overallColor};">${esc(p.overall)}</td></tr>` : ''}</table>
  <p>The full Quality Control report is attached as a spreadsheet.</p>
  <p style="color:#999;font-size:11px;">Automated email from Shakti Synergetics — Quality Control. Do not reply.</p>
</body></html>`

  const toList = toRaw.split(',').map((s) => s.trim()).filter(Boolean)
  const ccList = ccRaw ? ccRaw.split(',').map((s) => s.trim()).filter(Boolean) : []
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
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw: rawB64 }),
    },
  )
  const data = await res.json() as { id?: string; error?: unknown }
  if (!res.ok) throw new Error(`Gmail API error: ${JSON.stringify(data)}`)
  console.log(`[send-qc-email] Sent ${attachment.name}. Message ID:`, data.id)
}

// ── Retry queue (qc_email_queue — separate from the dryer's email_queue) ─────
async function processRetryQueue(): Promise<void> {
  const sb = adminClient()
  const { data: rows, error } = await sb
    .from('qc_email_queue')
    .select('*')
    .eq('status', 'pending')
    .lte('next_retry_at', new Date().toISOString())
    .lt('retry_count', MAX_RETRIES)
    .order('created_at', { ascending: true })
    .limit(10)

  if (error) { console.error('[qc-retry] Failed to fetch queue:', error.message); return }
  if (!rows || rows.length === 0) { console.log('[qc-retry] No pending emails.'); return }

  for (const row of rows) {
    try {
      await sendEmail(sanitize(row.payload as Record<string, unknown>))
      await sb.from('qc_email_queue').update({
        status: 'sent', last_tried_at: new Date().toISOString(), error: null,
      }).eq('id', row.id)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      const newCount = (row.retry_count ?? 0) + 1
      await sb.from('qc_email_queue').update({
        status: newCount >= MAX_RETRIES ? 'failed' : 'pending',
        retry_count: newCount,
        last_tried_at: new Date().toISOString(),
        next_retry_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
        error: msg,
      }).eq('id', row.id)
      console.error(`[qc-retry] Row ${row.id} failed (attempt ${newCount}): ${msg}`)
    }
  }
}

// ── Main handler ─────────────────────────────────────────────────────────────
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
    if (!payload.dedup_key) throw new Error('Missing dedup_key')

    // Claim the dedup key: an identical report is never emailed twice.
    const sb = adminClient()
    let claimId: number | null = null
    try {
      const { data, error } = await sb.from('qc_email_queue').insert({
        dedup_key: payload.dedup_key,
        kind: payload.kind,
        subject: payload.subject,
        payload,
        status: 'pending',
        next_retry_at: new Date().toISOString(),
      }).select('id').single()

      if (error) {
        if (error.code === '23505') {
          console.log('[send-qc-email] Duplicate report — already handled for', payload.dedup_key)
          return json({ ok: true, duplicate: true })
        }
        throw error
      }
      claimId = data?.id ?? null
    } catch (e) {
      console.warn('[send-qc-email] Dedup claim failed, sending without claim:', e)
    }

    try {
      await sendEmail(payload)
      if (claimId !== null) {
        await sb.from('qc_email_queue').update({
          status: 'sent', last_tried_at: new Date().toISOString(), error: null,
        }).eq('id', claimId)
      }
      return json({ ok: true })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      console.error('[send-qc-email] Send failed, leaving row pending for retry:', msg)
      if (claimId !== null) {
        await sb.from('qc_email_queue').update({
          status: 'pending', error: msg,
          next_retry_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
        }).eq('id', claimId)
      } else {
        await sb.from('qc_email_queue').upsert({
          dedup_key: payload.dedup_key, kind: payload.kind, subject: payload.subject, payload,
          status: 'pending', error: msg,
          next_retry_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
        }, { onConflict: 'dedup_key' })
      }
      return json({ ok: false, queued: true, error: msg })
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.error('[send-qc-email] Unexpected error:', msg)
    return json({ error: msg }, 500)
  }
})
