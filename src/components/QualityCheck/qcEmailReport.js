// ─────────────────────────────────────────────────────────────
// qcEmailReport — builds the Quality Control email report.
//
// Input is the SAME `values` object that is saved to quality_control_records on
// the final Save, so the email always matches what was saved. Output is a plain
// list of "ops" (banner / info block / title / table rows …) that the
// send-qc-email Edge Function renders into a styled .xlsx attachment.
//
// All layout decisions follow the website screens:
//   • Raw Material  → SpecTable (per material) or formula cards
//   • In-Process    → Fixed tests + every additional test + Mill-wise table (one report)
//   • Finished Goods→ visible cards, then the grade table (UPL Export/OMRI or party/standard grade)
// PASS/FAIL come from the same evaluate() the screens use. No formulas are shown.
// ─────────────────────────────────────────────────────────────

import { RAW_MATERIALS, IN_PROCESS_PINNED, IN_PROCESS, FINISHED_GOODS } from '../../data/qualityData.js'
import { UPL_GRADES, TABLE_GRADES } from '../../data/uplData.js'
import {
  evaluate,
  calcMoisture, calcSulphur, calcSieve, calcBulkDensity, calcPurity, calcMeshSize, calcSuspensibility,
} from '../../utils/qualityUtils.js'

const FN = { calcMoisture, calcSulphur, calcSieve, calcBulkDensity, calcPurity, calcMeshSize, calcSuspensibility }

// Grade names exactly as the Grade dropdown shows them.
const GRADE_LABEL = {
  normal: 'Normal', export: 'UPL Export', omri: 'UPL OMRI', colour: 'Colour',
  sumitomo: 'SUMITOMO CHEMICAL INDIA', hemani_v: 'HEMANI INDUSTRIES UNIT - V', lohiya: 'LOHIYA CHEMICAL LTD.',
  adama: 'ADAMA INDIA P LTD.', biostadt: 'BIOSTADT INDIA LTD.', sanaca: 'Sanaca Dubai', villacrop: 'Villa Crop',
  yellowstone: 'CropSure', pratasha: 'Pratasha', haychem: 'Haychem', farmalinx: 'Farmalinx',
  mcdonald: 'McDonald', iffco: 'IFFCO',
}
// Table-title grade label as the FG screen prints it.
const SCREEN_GRADE_LABEL = { export: 'UPL Export Grade', omri: 'UPL OMRI Grade', colour: 'Colour' }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// ── small helpers ────────────────────────────────────────────
const s = v => (v === null || v === undefined ? '' : String(v))
const has = v => s(v).trim() !== ''
const tableStatus = st => (st === 'PASS' ? 'Pass' : st === 'FAIL' ? 'Fail' : '—')

function fmtDate(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s(d))
  return m ? `${m[3]}-${MONTHS[+m[2] - 1] || m[2]}-${m[1]}` : s(d)
}

function overallOf(statuses) {
  if (!statuses.length) return ''
  if (statuses.includes('FAIL')) return 'FAIL'
  if (statuses.includes(null)) return 'Incomplete'
  return 'PASS'
}

// Small stable hash → dedup key changes only when the saved content changes.
function hash(str) {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return h.toString(16)
}
const safeName = x => s(x).replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '')

// ── op builders ──────────────────────────────────────────────
class Ops {
  constructor() { this.ops = [] }
  banner(text) { this.ops.push({ op: 'banner', text }) }
  sub(text) { this.ops.push({ op: 'sub', text }) }
  blank() { this.ops.push({ op: 'blank' }) }
  info(pairs) { this.ops.push({ op: 'info', pairs: pairs.map(([k, v]) => [k, s(v)]) }) }
  title(text, span) { this.ops.push(span ? { op: 'title', text, span } : { op: 'title', text }) }
  head(cols) { this.ops.push({ op: 'head', cols }) }
  group(text) { this.ops.push({ op: 'group', text }) }
  row(cols) { this.ops.push({ op: 'row', cols: cols.map(s) }) }
  overall(status) { if (status) this.ops.push({ op: 'overall', status }) }
}

// Formula card: Variable | Value | Unit rows then Result. Empty inputs stay empty.
// `inputs` is { [varKey]: value }.
function card(o, test, inputs, opts = {}) {
  const filled = test.variables.every(v => has(inputs[v.key]))
  const fn = FN[test.calcFn]
  const raw = filled && fn ? fn(inputs) : null
  const result = raw && typeof raw === 'object' ? raw.result : raw
  const inter = raw && typeof raw === 'object' ? raw : null

  // Two columns (Variable | Value). Units are already part of each variable's
  // description, e.g. "Burette reading (ml)", so there is no separate Unit column.
  o.title(opts.name || test.name, 2)
  o.head(['Variable', 'Value'])
  test.variables.forEach(v => o.row([`${v.label} — ${v.desc}`, inputs[v.key] ?? '']))
  if (opts.sampleTime !== undefined) {
    o.row(['Sample Time', opts.sampleTime])
    o.row(['Bag No.', opts.bagNo])
  }
  if (inter && test.intermediates) {
    test.intermediates.forEach(im => o.row([`${im.label} — ${im.desc} (intermediate)`, inter[im.key] ?? '']))
  }
  o.row(['Result', result !== null && result !== undefined ? `${result} ${test.resultUnit}` : ''])
  o.blank()
}

// Card inputs for a formula, read from the saved record (`<cardId>__<varKey>`),
// falling back to the stored formula-input map.
function cardInputs(test, values, fallbackMap) {
  const out = {}
  test.variables.forEach(v => {
    const direct = values[`${test.id}__${v.key}`]
    const fb = fallbackMap && fallbackMap[test.id] ? fallbackMap[test.id][v.key] : undefined
    out[v.key] = has(direct) ? s(direct) : (has(fb) ? s(fb) : '')
  })
  return out
}

// SpecTable (Raw Material + Persistent Foaming group). Returns the ruled statuses.
function specTable(o, params, values) {
  const hasRule = params.some(p => p.rule)
  o.head(['Parameter', 'Specification', 'Observation', ...(hasRule ? ['Result'] : [])])
  const statuses = []
  params.forEach(p => {
    const v = s(values[p.id])
    const st = evaluate(v, p.rule)
    if (p.rule) statuses.push(st)
    o.row([
      p.name + (p.method ? ` (${p.method})` : ''),
      p.specification,
      has(v) ? `${v}${p.unit ? ' ' + p.unit : ''}` : '',
      ...(hasRule ? [st || ''] : []),
    ])
  })
  o.blank()
  return statuses
}

function groupRows(rowsDef) {
  const g = []
  let cur = null
  rowsDef.forEach(r => {
    if (r.group !== cur) { g.push({ heading: r.group, rows: [] }); cur = r.group }
    g[g.length - 1].rows.push(r)
  })
  return g
}

function header(o, tab, pairs) {
  o.banner('Shakti Synergetics — Quality Control')
  o.sub(tab)
  o.blank()
  o.info(pairs)
  o.blank()
}

function withBrand(label, brand) { return has(brand) ? `${label} – ${brand}` : label }

// ═════════════════════════════════════════════════════════════
// RAW MATERIAL
// ═════════════════════════════════════════════════════════════
function buildRm(values) {
  const mat = RAW_MATERIALS.find(m => m.id === values.material)
  if (!mat) return null
  const o = new Ops()
  const label = withBrand(mat.label, values.brand)
  header(o, 'Raw Materials', [
    ['Received Date', fmtDate(values.date)], ['Tested By', values.tested_by], ['Invoice No.', values.invoice_no],
    ['Supplier Name', values.supplier_name], ['Batch No.', values.batch_no], ['Time', values.time], ['Material', label],
  ])

  let overall = ''
  if (mat.type === 'spec') {
    o.title(label)
    overall = overallOf(specTable(o, mat.params, values))
    o.overall(overall)
  } else {
    mat.tests.forEach(t => card(o, t, cardInputs(t, values)))
  }

  return {
    ops: o.ops, overall,
    subject: `[QC] Raw Material | ${mat.label} | Batch ${s(values.batch_no)} | ${fmtDate(values.date)}`,
    fileName: `QC_RawMaterial_${safeName(mat.label)}_${safeName(values.batch_no)}_${s(values.date)}.xlsx`,
    summary: [['Report', 'Raw Material'], ['Material', label], ['Received Date', fmtDate(values.date)],
      ['Batch No.', values.batch_no], ['Supplier', values.supplier_name], ['Tested By', values.tested_by]],
  }
}

// ═════════════════════════════════════════════════════════════
// IN-PROCESS — ONE report: fixed tests + every additional test + mill table.
// Filled values show; anything not filled stays empty.
// ═════════════════════════════════════════════════════════════
function buildIp(values, ipFormulaInputs) {
  const o = new Ops()
  header(o, 'In-Process', [
    ['Manufacturing Date', fmtDate(values.date)], ['Tested By', values.tested_by],
    ['Batch No.', values.batch_no], ['Time', values.time],
  ])

  o.sub('Fixed Tests'); o.blank()
  IN_PROCESS_PINNED.forEach(item => item.tests.forEach(f => card(o, f, cardInputs(f, values, ipFormulaInputs))))

  o.sub('Additional Tests'); o.blank()
  IN_PROCESS.forEach(sel => sel.tests.forEach(f => card(o, f, cardInputs(f, values, ipFormulaInputs), { name: sel.label })))

  // Mill-wise Suspensibility — all V1..V10 rows, as on screen.
  const mills = Array.isArray(values.ip_mill_rows) ? values.ip_mill_rows : []
  o.title('Mill-wise Suspensibility', 5)
  o.head(['Mill', 'BR (ml)', 'Suspension (%)', 'Flow Rate (L/hr)', 'Pass'])
  mills.forEach(r => o.row([r.mill, r.br, r.susp, r.flowRate, r.pass]))

  return {
    ops: o.ops, overall: '',
    subject: `[QC] In-Process | Batch ${s(values.batch_no)} | ${fmtDate(values.date)}`,
    fileName: `QC_InProcess_${safeName(values.batch_no)}_${s(values.date)}.xlsx`,
    summary: [['Report', 'In-Process'], ['Manufacturing Date', fmtDate(values.date)],
      ['Batch No.', values.batch_no], ['Time', values.time], ['Tested By', values.tested_by]],
  }
}

// ═════════════════════════════════════════════════════════════
// FINISHED GOODS
// ═════════════════════════════════════════════════════════════
function buildFg(values) {
  const product = FINISHED_GOODS.find(p => p.id === values.product) || FINISHED_GOODS[0]
  const grade = values.grade || 'normal'
  const isUpl = grade === 'export' || grade === 'omri'
  const tableGrade = isUpl ? null : (TABLE_GRADES[grade] || TABLE_GRADES.normal)
  const rowsDef = isUpl ? UPL_GRADES[grade] : (tableGrade ? tableGrade.rows : [])
  const hidden = isUpl ? (UPL_GRADES[grade].hideTests || []) : (tableGrade ? (tableGrade.hiddenCards || []) : [])
  const nameOverrides = tableGrade ? (tableGrade.nameOverrides || {}) : {}
  const formulaMap = values.fg_formula_inputs && typeof values.fg_formula_inputs === 'object' ? values.fg_formula_inputs : {}

  const o = new Ops()
  header(o, 'Finished Goods', [
    ['Manufactured Date', fmtDate(values.date)], ['Tested By', values.tested_by], ['Batch No.', values.batch_no],
    ['Product', withBrand(product.label, values.brand)], ['Grade', GRADE_LABEL[grade] || grade], ['Select Dryer', values.dryer],
  ])

  const statuses = []
  const sieveLogs = { fg_wetSieve: values.fg_wetSieve_log, fg_drySieve: values.fg_drySieve_log }

  product.tests.forEach(tst => {
    if (hidden.includes(tst.id)) return

    if (tst.calcFn) {
      const isSieve = tst.id === 'fg_wetSieve' || tst.id === 'fg_drySieve'
      const log = isSieve && isUpl && Array.isArray(sieveLogs[tst.id]) ? sieveLogs[tst.id] : null
      const inputs = cardInputs(tst, values, formulaMap)
      const name = nameOverrides[tst.id]

      if (isSieve && isUpl) {
        // Export/OMRI: card + the "recorded" log (Micron / Result / Status / Sample Time / Bag No. / Time)
        card(o, tst, inputs, { name })
        o.title(`${tst.name} — recorded`, 6)
        o.head(['Micron', 'Result', 'Status', 'Sample Time', 'Bag No.', 'Time'])
        ;(log || []).forEach((e, i) => o.row([`${i + 1}.  ${s(e.targetLabel)}`, e.result, tableStatus(e.status), e.sampleTime || '', e.bagNo || '', e.time]))
        o.blank()
      } else {
        let meta = {}
        if (tst.id === 'fg_susp') {
          // Use the last recorded log entry for inputs + sample meta.
          // The formula card is cleared after each Record press, so the flat
          // fg_susp__* keys in values are empty. The log entry carries the
          // authoritative inputs (sulphurContent, sampleWeight, N, BR),
          // sample time, bag no. and result.
          const suspLog = Array.isArray(values.fg_susp_log) ? values.fg_susp_log : []
          const lastSusp = suspLog.length > 0 ? suspLog[suspLog.length - 1] : null
          const suspInputs = lastSusp ? {
            sulphurContent: s(lastSusp.sulphurContent),
            sampleWeight:   s(lastSusp.sampleWeight),
            N:              s(lastSusp.N),
            BR:             s(lastSusp.BR),
          } : inputs
          meta = {
            sampleTime: lastSusp ? s(lastSusp.sampleTime) : s(values.fg_susp_sample_time),
            bagNo:      lastSusp ? s(lastSusp.bagNo)      : s(values.fg_susp_bag_no),
          }
          card(o, tst, suspInputs, { name, ...meta })
        } else {
          if (isSieve) meta = { sampleTime: s(values[`${tst.id}_sample_time`]), bagNo: s(values[`${tst.id}_bag_no`]) }
          card(o, tst, inputs, { name, ...meta })
        }
      }
    } else if (tst.type === 'moisture-readings') {
      const log = Array.isArray(values.fg_moisture_log) ? values.fg_moisture_log : []
      const rule = isUpl ? { type: 'range', min: 1.5, max: grade === 'omri' ? 2.3 : 2.2 } : null
      o.title(`${tst.name} — recorded`, isUpl ? 6 : 5)
      o.head(['Reading', `Result (${tst.unit})`, ...(isUpl ? ['Status'] : []), 'Sample Time', 'Bag No.', 'Time'])
      log.forEach((e, i) => o.row([
        i + 1, e.result, ...(isUpl ? [tableStatus(evaluate(e.result, rule))] : []), e.sampleTime || '', e.bagNo || '', e.time,
      ]))
      o.blank()
    } else if (tst.type === 'spec-single') {
      const sv = s(values[tst.id])
      o.title(tst.name, 2)
      o.head(['Method', 'Value'])
      o.row([tst.method || '', has(sv) ? `${sv}${tst.unit ? ' ' + tst.unit : ''}` : ''])
      o.blank()
    } else if (tst.type === 'spec-group') {
      o.title(tst.name)
      statuses.push(...specTable(o, tst.params, values))
    }
  })

  // Grade parameter table (values were saved under each row's id)
  const gl = SCREEN_GRADE_LABEL[grade] || GRADE_LABEL[grade] || grade
  o.title(isUpl ? `UPL Parameters – ${gl}` : `${tableGrade.title} – ${gl}`)
  o.head(isUpl ? ['Parameter', 'Specification', 'Result', 'Status'] : ['Parameter', 'Specification', 'Observation', 'Result'])
  groupRows(rowsDef).forEach(grp => {
    o.group(grp.heading)
    grp.rows.forEach(r => {
      const v = s(values[r.id])
      const st = evaluate(v, r.rule)
      if (r.rule) statuses.push(st)
      o.row([r.parameter + (r.unit ? ` (${r.unit})` : ''), r.specDisplay, v, tableStatus(st)])
    })
  })
  o.blank()

  const overall = overallOf(statuses)
  o.overall(overall)

  const gradeName = GRADE_LABEL[grade] || grade
  return {
    ops: o.ops, overall,
    subject: `[QC] Finished Goods | ${gradeName} | Batch ${s(values.batch_no)} | ${s(values.dryer)} | ${fmtDate(values.date)}`,
    fileName: `QC_FinishedGoods_${safeName(gradeName)}_${safeName(values.batch_no)}_${s(values.date)}.xlsx`,
    summary: [['Report', 'Finished Goods'], ['Product', withBrand(product.label, values.brand)], ['Grade', gradeName],
      ['Manufactured Date', fmtDate(values.date)], ['Batch No.', values.batch_no], ['Dryer', values.dryer], ['Tested By', values.tested_by]],
  }
}

// ═════════════════════════════════════════════════════════════
// Public API
//   tab    : 'rm' | 'ip' | 'fg'
//   values : the `values` object saved to quality_control_records
//   extra  : { ipFormulaInputs } — In-Process card inputs for EVERY test
//            (the saved DOM scrape only contains the currently selected one)
// Returns the Edge Function payload, or null when nothing can be built.
// ═════════════════════════════════════════════════════════════
export function buildQcEmailPayload(tab, values, extra = {}) {
  if (!values) return null
  const built = tab === 'rm' ? buildRm(values)
    : tab === 'ip' ? buildIp(values, extra.ipFormulaInputs || {})
    : tab === 'fg' ? buildFg(values)
    : null
  if (!built) return null

  // Content hash (without per-field timestamps) → identical re-sends are suppressed,
  // while a genuinely edited re-save produces a new key and is emailed.
  const { __ts, ...content } = values   // eslint-disable-line no-unused-vars
  const dedupKey = `${tab}|${s(values.date)}|${s(values.batch_no)}|${hash(JSON.stringify(built.ops) + JSON.stringify(content))}`

  return {
    kind: tab,
    dedup_key: dedupKey,
    subject: built.subject,
    file_name: built.fileName,
    summary: built.summary.map(([k, v]) => [k, s(v)]),
    overall: built.overall,
    ops: built.ops,
  }
}
