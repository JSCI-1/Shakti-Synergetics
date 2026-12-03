import { writeFileSync } from 'fs'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'
const __dir = dirname(fileURLToPath(import.meta.url))

const enc = new TextEncoder()
function xml(s) {
  return String(s??'').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g,'')
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')
}
const colLetter = i => {
  if (i < 26) return String.fromCharCode(65 + i)
  return String.fromCharCode(65 + Math.floor(i/26) - 1) + String.fromCharCode(65 + (i%26))
}
const lineCount = (text, width) =>
  Math.max(1, ...String(text??'').split('\n').map(t => Math.ceil(t.length / (width*0.95))))

// 17 columns: Batch No. + 16 data cols
// Widths: batch=12, tank cols=22, time cols=12
const COLS = [
  { label:'Batch No.\nBatch No.', w:12 },
  // Batch Charge In
  { label:'Tank', w:22 }, { label:'Start', w:12 }, { label:'Stop', w:12 },
  // High Speed Mixing
  { label:'Tank', w:22 }, { label:'Start', w:12 }, { label:'Stop', w:12 },
  // Transfer HS to LS
  { label:'Tank', w:22 }, { label:'Start', w:12 }, { label:'Stop', w:12 },
  // 1st Storage
  { label:'Start', w:12 }, { label:'Stop', w:12 },
  // 2nd Storage
  { label:'Start', w:12 }, { label:'Stop', w:12 },
  // Finish Slurry
  { label:'Tank', w:22 }, { label:'Start', w:12 }, { label:'Stop', w:12 },
]
const NCOLS = COLS.length  // 17

const COLOR = {
  dark:'FF1A1A1A', orange:'FFB85C2C', head:'FFF5F0EA', soft:'FFFDF8F4',
  group:'FFE8E0D8', alt:'FFFAF7F4',
}

class Styles {
  constructor(){
    this.fonts=['<font><sz val="9"/><color rgb="FF000000"/><name val="Calibri"/><family val="2"/></font>']
    this.fills=['<fill><patternFill patternType="none"/></fill>','<fill><patternFill patternType="gray125"/></fill>']
    this.borders=['<border><left/><right/><top/><bottom/><diagonal/></border>']
    this.xfs=['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>']
    this.cache=new Map()
  }
  idx(list,item){const i=list.indexOf(item);if(i>=0)return i;list.push(item);return list.length-1}
  get(s){
    const key=JSON.stringify(s); const hit=this.cache.get(key); if(hit!==undefined)return hit
    const font=`<font>${s.bold?'<b/>':''}${s.italic?'<i/>':''}<sz val="${s.size??9}"/><color rgb="FF000000"/><name val="Calibri"/><family val="2"/></font>`
    const fillXml = s.fill
      ? `<fill><patternFill patternType="solid"><fgColor rgb="${s.fill}"/></patternFill></fill>`
      : this.fills[0]
    const fillId = s.fill ? this.idx(this.fills, fillXml) : 0
    const edge=n=>`<${n} style="thin"><color rgb="FF000000"/></${n}>`
    const medge=n=>`<${n} style="medium"><color rgb="FF000000"/></${n}>`
    const border = s.border==='thin'
      ? `<border>${edge('left')}${edge('right')}${edge('top')}${edge('bottom')}<diagonal/></border>`
      : s.border==='medium'
        ? `<border>${medge('left')}${medge('right')}${medge('top')}${medge('bottom')}<diagonal/></border>`
        : this.borders[0]
    const fontId=this.idx(this.fonts,font)
    const borderId=this.idx(this.borders,border)
    const align=`<alignment${s.h?` horizontal="${s.h}"`:''}${s.v?` vertical="${s.v}"`:' vertical="center"'}${s.wrap?' wrapText="1"':''}${s.indent?` indent="${s.indent}"`:''}/>`
    const xf=`<xf numFmtId="0" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${align}</xf>`
    const id=this.idx(this.xfs,xf); this.cache.set(key,id); return id
  }
  toXml(){
    const list=(tag,items)=>`<${tag} count="${items.length}">${items.join('')}</${tag}>`
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'+
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'+
      list('fonts',this.fonts)+list('fills',this.fills)+list('borders',this.borders)+
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'+
      list('cellXfs',this.xfs)+
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'+
      '</styleSheet>'
  }
}

const NUMERIC=/^-?(0|[1-9]\d{0,14})(\.\d{1,10})?$/
function cellXml(ref,value,style){
  const v=value===null||value===undefined?'':String(value)
  if(v==='')return `<c r="${ref}" s="${style}"/>`
  if(NUMERIC.test(v))return `<c r="${ref}" s="${style}"><v>${v}</v></c>`
  return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`
}

const CRC_TABLE=(()=>{const t=new Uint32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xEDB88320^(c>>>1):c>>>1;t[n]=c>>>0}return t})()
function crc32(data){let c=0xFFFFFFFF;for(let i=0;i<data.length;i++)c=CRC_TABLE[(c^data[i])&0xFF]^(c>>>8);return(c^0xFFFFFFFF)>>>0}
function zipStored(files){
  const DOS_TIME=0,DOS_DATE=((2026-1980)<<9)|(1<<5)|1
  const parts=[],central=[];let offset=0
  for(const f of files){
    const name=enc.encode(f.name);const crc=crc32(f.data)
    const lh=new DataView(new ArrayBuffer(30))
    lh.setUint32(0,0x04034b50,true);lh.setUint16(4,20,true);lh.setUint16(6,0x0800,true)
    lh.setUint16(8,0,true);lh.setUint16(10,DOS_TIME,true);lh.setUint16(12,DOS_DATE,true)
    lh.setUint32(14,crc,true);lh.setUint32(18,f.data.length,true);lh.setUint32(22,f.data.length,true)
    lh.setUint16(26,name.length,true);lh.setUint16(28,0,true)
    parts.push(new Uint8Array(lh.buffer),name,f.data)
    const ch=new DataView(new ArrayBuffer(46))
    ch.setUint32(0,0x02014b50,true);ch.setUint16(4,20,true);ch.setUint16(6,20,true);ch.setUint16(8,0x0800,true)
    ch.setUint16(10,0,true);ch.setUint16(12,DOS_TIME,true);ch.setUint16(14,DOS_DATE,true)
    ch.setUint32(16,crc,true);ch.setUint32(20,f.data.length,true);ch.setUint32(24,f.data.length,true)
    ch.setUint16(28,name.length,true);ch.setUint16(30,0,true);ch.setUint16(32,0,true)
    ch.setUint16(34,0,true);ch.setUint16(36,0,true);ch.setUint32(38,0,true);ch.setUint32(42,offset,true)
    central.push(new Uint8Array(ch.buffer),name)
    offset+=30+name.length+f.data.length
  }
  const cdSize=central.reduce((n,p)=>n+p.length,0)
  const end=new DataView(new ArrayBuffer(22))
  end.setUint32(0,0x06054b50,true);end.setUint16(4,0,true);end.setUint16(6,0,true)
  end.setUint16(8,files.length,true);end.setUint16(10,files.length,true)
  end.setUint32(12,cdSize,true);end.setUint32(16,offset,true);end.setUint16(20,0,true)
  const all=[...parts,...central,new Uint8Array(end.buffer)]
  const out=new Uint8Array(all.reduce((n,p)=>n+p.length,0))
  let pos=0;for(const p of all){out.set(p,pos);pos+=p.length}
  return out
}

function buildSheet(rows_xml, merges, st){
  const cols = COLS.map((c,i)=>`<col min="${i+1}" max="${i+1}" width="${c.w}" customWidth="1"/>`).join('')
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'+
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'+
    '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>'+
    `<dimension ref="A1:${colLetter(NCOLS-1)}${rows_xml.length}"/>` +
    '<sheetViews><sheetView showGridLines="1" workbookViewId="0"><pane xSplit="1" ySplit="3" topLeftCell="B4" activePane="bottomRight" state="frozenSplit"/></sheetView></sheetViews>'+
    '<sheetFormatPr defaultRowHeight="14"/>'+
    `<cols>${cols}</cols>`+
    `<sheetData>${rows_xml.map((r,i)=>`<row r="${i+1}" ht="${r.ht}" customHeight="1">${r.cells}</row>`).join('')}</sheetData>`+
    (merges.length?`<mergeCells count="${merges.length}">${merges.map(m=>`<mergeCell ref="${m}"/>`).join('')}</mergeCells>`:'')+
    '<pageMargins left="0.3" right="0.3" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>'+
    '<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>'+
    '</worksheet>'
}

function buildXlsx(sheet_xml, styles){
  const head='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const files=[
    {name:'[Content_Types].xml',data:enc.encode(head+'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>')},
    {name:'_rels/.rels',data:enc.encode(head+'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>')},
    {name:'xl/workbook.xml',data:enc.encode(head+'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Batch Traceability" sheetId="1" r:id="rId1"/></sheets></workbook>')},
    {name:'xl/_rels/workbook.xml.rels',data:enc.encode(head+'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>')},
    {name:'xl/worksheets/sheet1.xml',data:enc.encode(sheet_xml)},
    {name:'xl/styles.xml',data:enc.encode(styles.toXml())},
  ]
  return zipStored(files)
}

// helpers
function fmt12(v){
  const m=/^(\d{1,2}):(\d{2})$/.exec(String(v||'').trim())
  if(!m)return '--'
  const h=parseInt(m[1],10); if(isNaN(h)||h<0||h>23)return String(v)
  const h12=h%12===0?12:h%12
  return `${String(h12).padStart(2,'0')}:${m[2]} ${h>=12?'PM':'AM'}`
}
const TANK={
  'Attrition-1st-1.6MT':'1st Attrition M...',
  'Attrition-2nd-1.2MT':'2nd Attrition M...',
  'HST-1st-8MT':'HST 1st - 8 MT','HST-2nd-6MT':'HST 2nd - 6 MT',
  'HS-1(6000)':'HS-1 (6000)','HS-2(4000)':'HS-2 (4000)',
  'HS-3(6000)':'HS-3 (6000)','NM(2000)':'NM (2000)',
  'LST1':'LST 1','LST2':'LST 2','LST1/2':'LST 1/2',
  'FST 1/2':'FST 1/2','FST 1':'FST 1','FST 2':'FST 2',
}
const tl = v => TANK[v]||v||'--'
const sh = v => (v===''||v==null)?'--':String(v)

// SAMPLE DATA
const DATA = [
  { batch_no:'4586', charge_tank:'Attrition-2nd-1.2MT', charge_start:'07:10', charge_stop:'07:25', hs_tank:'Attrition-2nd-1.2MT', hs_start:'07:25', hs_stop:'07:55', lst_tank:'LST1/2', lst_start:'07:55', lst_stop:'08:05', s1_start:'07:55', s1_stop:'08:05', s2_start:'07:55', s2_stop:'', finish_tank:'FST 1/2', finish_start:'07:55', finish_stop:'' },
  { batch_no:'4587', charge_tank:'Attrition-1st-1.6MT', charge_start:'07:15', charge_stop:'07:35', hs_tank:'Attrition-1st-1.6MT', hs_start:'07:35', hs_stop:'08:00', lst_tank:'LST1/2', lst_start:'08:00', lst_stop:'08:15', s1_start:'08:00', s1_stop:'08:10', s2_start:'08:00', s2_stop:'', finish_tank:'FST 1', finish_start:'08:10', finish_stop:'' },
  { batch_no:'4588', charge_tank:'HST-2nd-6MT',         charge_start:'07:30', charge_stop:'08:40', hs_tank:'HST-2nd-6MT',         hs_start:'08:40', hs_stop:'09:10', lst_tank:'LST1/2', lst_start:'09:10', lst_stop:'09:30', s1_start:'09:10', s1_stop:'09:20', s2_start:'09:10', s2_stop:'', finish_tank:'FST 2', finish_start:'09:20', finish_stop:'' },
  { batch_no:'4589', charge_tank:'Attrition-2nd-1.2MT', charge_start:'08:05', charge_stop:'08:20', hs_tank:'Attrition-2nd-1.2MT', hs_start:'08:20', hs_stop:'08:50', lst_tank:'LST1/2', lst_start:'08:50', lst_stop:'09:00', s1_start:'08:50', s1_stop:'09:00', s2_start:'08:50', s2_stop:'', finish_tank:'FST 1/2', finish_start:'09:00', finish_stop:'' },
  { batch_no:'4590', charge_tank:'Attrition-1st-1.6MT', charge_start:'08:15', charge_stop:'08:35', hs_tank:'Attrition-1st-1.6MT', hs_start:'08:35', hs_stop:'09:00', lst_tank:'LST1/2', lst_start:'09:00', lst_stop:'09:15', s1_start:'09:00', s1_stop:'09:05', s2_start:'09:00', s2_stop:'', finish_tank:'FST 1', finish_start:'09:05', finish_stop:'' },
  { batch_no:'4591', charge_tank:'Attrition-2nd-1.2MT', charge_start:'09:10', charge_stop:'09:30', hs_tank:'Attrition-2nd-1.2MT', hs_start:'09:30', hs_stop:'10:00', lst_tank:'LST1/2', lst_start:'10:00', lst_stop:'10:15', s1_start:'10:00', s1_stop:'10:05', s2_start:'09:15', s2_stop:'', finish_tank:'FST 1/2', finish_start:'10:05', finish_stop:'' },
  { batch_no:'4592', charge_tank:'Attrition-1st-1.6MT', charge_start:'09:15', charge_stop:'09:35', hs_tank:'Attrition-1st-1.6MT', hs_start:'09:35', hs_stop:'10:05', lst_tank:'LST1/2', lst_start:'10:05', lst_stop:'10:20', s1_start:'10:05', s1_stop:'10:10', s2_start:'10:05', s2_stop:'', finish_tank:'FST 2', finish_start:'10:10', finish_stop:'' },
  { batch_no:'4593', charge_tank:'Attrition-2nd-1.2MT', charge_start:'10:15', charge_stop:'10:30', hs_tank:'Attrition-2nd-1.2MT', hs_start:'10:30', hs_stop:'10:55', lst_tank:'LST1/2', lst_start:'10:55', lst_stop:'11:10', s1_start:'10:55', s1_stop:'11:00', s2_start:'10:55', s2_stop:'', finish_tank:'FST 1', finish_start:'11:00', finish_stop:'' },
  { batch_no:'4594', charge_tank:'Attrition-1st-1.6MT', charge_start:'10:20', charge_stop:'10:35', hs_tank:'Attrition-1st-1.6MT', hs_start:'10:35', hs_stop:'11:00', lst_tank:'LST1/2', lst_start:'11:00', lst_stop:'11:20', s1_start:'11:00', s1_stop:'11:00', s2_start:'11:00', s2_stop:'', finish_tank:'FST 1/2', finish_start:'11:00', finish_stop:'' },
]
const TOTALS = { hs1:'2:30', hs2:'', hs3:'', nm:'' }

// BUILD THE REPORT
const st = new Styles()
const rows_xml = []
const merges = []
let r = 0

function addRow(cells_arr, ht){
  r++
  const cells = cells_arr.map((v,i)=>cellXml(`${colLetter(i)}${r}`,v,0)).join('')
  // we'll set styles properly below — this is a placeholder
  rows_xml.push({ht, cells})
}

// We build manually so we can set per-cell styles and merges
function pushRow(cellDefs, ht){
  r++
  const cells = cellDefs.map(({ref,val,sid})=>cellXml(ref,val,sid)).join('')
  rows_xml.push({ht, cells})
}
function C(col, val, sid){ return { ref:`${colLetter(col)}${r+1}`, val, sid } }

// ── ROW 1: BANNER ────────────────────────────────────────────────────────────
{
  const sid = st.get({bold:true, size:14, fill:COLOR.dark, h:'left', indent:1})
  const sid2 = st.get({fill:COLOR.dark})
  const defs = []
  defs.push({ref:`A${r+1}`, val:'Shakti Synergetics - Batch Operator  |  Batch Traceability Records', sid})
  for(let i=1;i<NCOLS;i++) defs.push({ref:`${colLetter(i)}${r+1}`, val:'', sid:sid2})
  r++; rows_xml.push({ht:28, cells:defs.map(d=>cellXml(d.ref,d.val,d.sid)).join('')})
  merges.push(`A${r}:${colLetter(NCOLS-1)}${r}`)
}

// ── ROW 2: INFO BAR ──────────────────────────────────────────────────────────
{
  const lbl = st.get({bold:true, fill:COLOR.head, border:'thin', h:'left', indent:1})
  const val = st.get({fill:COLOR.head, border:'thin', h:'left', indent:1})
  const defs = []
  const info = [['Date','28-Nov-2026'],['Checked By','Ramesh Jadhav'],['Approved By','Sunil Patil'],['Saved At','28-Nov-2026, 08:15 PM']]
  // pack into available columns: label col, value col, repeat
  let col = 0
  for(const [k,v] of info){
    if(col+1 < NCOLS){
      defs.push({ref:`${colLetter(col)}${r+1}`, val:k, sid:lbl})
      defs.push({ref:`${colLetter(col+1)}${r+1}`, val:v, sid:val})
      col += 2
    }
  }
  // fill rest
  while(col < NCOLS){ defs.push({ref:`${colLetter(col)}${r+1}`, val:'', sid:val}); col++ }
  r++; rows_xml.push({ht:18, cells:defs.map(d=>cellXml(d.ref,d.val,d.sid)).join('')})
}

// ── ROW 3: GROUP HEADER (merged spans like the UI) ───────────────────────────
// Groups: Batch No.(1) | Batch Charge In(3) | High Speed Mixing(3) |
//         Transfer HS to LS(3) | 1st Storage(2) | 2nd Storage(2) | Finish Slurry(3)
{
  const grpSid  = st.get({bold:true, size:9, fill:COLOR.group, border:'thin', h:'center', v:'center', wrap:true})
  const batchSid = st.get({bold:true, size:9, fill:COLOR.group, border:'thin', h:'center', v:'center', wrap:true})
  const groups = [
    { label:'Batch No.', span:1, col:0 },
    { label:'Batch Charge In', span:3, col:1 },
    { label:'High Speed Mixing', span:3, col:4 },
    { label:'Transfer HS to LS (LST 1/2)', span:3, col:7 },
    { label:'1st Storage', span:2, col:10 },
    { label:'2nd Storage', span:2, col:12 },
    { label:'Finish Slurry', span:3, col:14 },
  ]
  const defs = []
  for(const g of groups){
    defs.push({ref:`${colLetter(g.col)}${r+1}`, val:g.label, sid:g.label==='Batch No.'?batchSid:grpSid})
    for(let i=1;i<g.span;i++) defs.push({ref:`${colLetter(g.col+i)}${r+1}`, val:'', sid:grpSid})
    if(g.span>1) merges.push(`${colLetter(g.col)}${r+1}:${colLetter(g.col+g.span-1)}${r+1}`)
  }
  r++; rows_xml.push({ht:28, cells:defs.map(d=>cellXml(d.ref,d.val,d.sid)).join('')})
}

// ── ROW 4: SUB-HEADER (Tank / Start / Stop etc.) ─────────────────────────────
{
  const hSid = st.get({bold:true, size:9, fill:COLOR.head, border:'thin', h:'center', v:'center', wrap:true})
  const subHeaders = [
    'Batch No.',
    'Tank','Start','Stop',
    'Tank','Start','Stop',
    'Tank','Start','Stop',
    'Start','Stop',
    'Start','Stop',
    'Tank','Start','Stop',
  ]
  const defs = subHeaders.map((h,i)=>({ref:`${colLetter(i)}${r+1}`, val:h, sid:hSid}))
  r++; rows_xml.push({ht:22, cells:defs.map(d=>cellXml(d.ref,d.val,d.sid)).join('')})
}

// ── DATA ROWS ────────────────────────────────────────────────────────────────
DATA.forEach((row, idx) => {
  const fill = idx%2===0 ? undefined : COLOR.alt
  const cellSid  = st.get({size:9, fill, border:'thin', h:'center', v:'center'})
  const batchSid = st.get({size:9, bold:true, fill, border:'thin', h:'center', v:'center'})
  const vals = [
    sh(row.batch_no),
    tl(row.charge_tank), fmt12(row.charge_start), fmt12(row.charge_stop),
    tl(row.hs_tank),     fmt12(row.hs_start),     fmt12(row.hs_stop),
    tl(row.lst_tank),    fmt12(row.lst_start),     fmt12(row.lst_stop),
    fmt12(row.s1_start), fmt12(row.s1_stop),
    fmt12(row.s2_start), fmt12(row.s2_stop),
    tl(row.finish_tank), fmt12(row.finish_start),  fmt12(row.finish_stop),
  ]
  const defs = vals.map((v,i)=>({ref:`${colLetter(i)}${r+1}`, val:v, sid:i===0?batchSid:cellSid}))
  r++; rows_xml.push({ht:20, cells:defs.map(d=>cellXml(d.ref,d.val,d.sid)).join('')})
})

// ── BLANK ─────────────────────────────────────────────────────────────────────
{ r++; rows_xml.push({ht:10, cells:''}) }

// ── TOTAL RUNNING HOURS ───────────────────────────────────────────────────────
{
  const titleSid = st.get({bold:true, size:10, fill:COLOR.soft, border:'thin', h:'left', indent:1})
  const tileFill = st.get({fill:COLOR.soft, border:'thin'})
  const defs = [{ref:`A${r+1}`, val:'Total Running Hours', sid:titleSid}]
  for(let i=1;i<NCOLS;i++) defs.push({ref:`${colLetter(i)}${r+1}`, val:'', sid:tileFill})
  merges.push(`A${r+1}:${colLetter(NCOLS-1)}${r+1}`)
  r++; rows_xml.push({ht:22, cells:defs.map(d=>cellXml(d.ref,d.val,d.sid)).join('')})
}
{
  const hSid = st.get({bold:true, size:9, fill:COLOR.head, border:'thin', h:'center'})
  const dSid = st.get({size:9, border:'thin', h:'center'})
  const tanks = [['HS-1 (6000 Lt.)',TOTALS.hs1],['HS-2 (4000 Lt.)',TOTALS.hs2||'--'],['HS-3 (6000 Lt.)',TOTALS.hs3||'--'],['NM (2000 Lt.)',TOTALS.nm||'--']]
  for(const [lbl,val] of tanks){
    const defs = [
      {ref:`A${r+1}`, val:lbl, sid:hSid},
      {ref:`B${r+1}`, val:val, sid:dSid},
    ]
    for(let i=2;i<NCOLS;i++) defs.push({ref:`${colLetter(i)}${r+1}`, val:'', sid:dSid})
    r++; rows_xml.push({ht:18, cells:defs.map(d=>cellXml(d.ref,d.val,d.sid)).join('')})
  }
}

const sheetXml = buildSheet(rows_xml, merges, st)
const bytes = buildXlsx(sheetXml, st)
const outPath = join(__dir, 'sample-Batch_Traceability_2026-11-28_v3.xlsx')
writeFileSync(outPath, bytes)
console.log('Done:', bytes.length, 'bytes ->', outPath)
