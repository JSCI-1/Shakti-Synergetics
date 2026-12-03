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
  return String.fromCharCode(64 + Math.floor(i/26)) + String.fromCharCode(65 + (i%26))
}

const NCOLS = 15  // 15 columns: Batch No. + 14 data cols (Finish Slurry = Tank only)

// Auto-fit: track the widest text in each column across ALL rows.
// Excel column width unit ≈ width of "0" in the Normal font (Calibri 9pt ≈ 5.5px).
// Formula: width = (maxChars * charWidthPx + 5) / charWidthPx  where charWidthPx ≈ 5.5
// Simpler: width = maxChars * 1.15 + 1   (empirically good for Calibri 9pt)
// We also enforce a minimum of 6 so tiny columns don't collapse.
const _maxLen = new Array(NCOLS).fill(0)
function trackWidths(vals) {
  vals.forEach((v, i) => {
    if (i < NCOLS) {
      const len = String(v ?? '').length
      if (len > _maxLen[i]) _maxLen[i] = len
    }
  })
}
function computedColXml() {
  return _maxLen
    .map((len, i) => {
      const w = Math.max(len * 1.15 + 1, 6)
      return `<col min="${i+1}" max="${i+1}" width="${w.toFixed(2)}" customWidth="1"/>`
    })
    .join('')
}

const NUMERIC=/^-?(0|[1-9]\d{0,14})(\.\d{1,10})?$/
function cellXml(ref,value,sid){
  const v=value===null||value===undefined?'':String(value)
  if(v==='')return `<c r="${ref}" s="${sid}"/>`
  if(NUMERIC.test(v))return `<c r="${ref}" s="${sid}"><v>${v}</v></c>`
  return `<c r="${ref}" s="${sid}" t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`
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
    const key=JSON.stringify(s);const hit=this.cache.get(key);if(hit!==undefined)return hit
    const font=`<font>${s.bold?'<b/>':''}<sz val="${s.size??9}"/><color rgb="FF000000"/><name val="Calibri"/><family val="2"/></font>`
    const edge=n=>`<${n} style="thin"><color rgb="FF000000"/></${n}>`
    const border=s.border==='thin'
      ? `<border>${edge('left')}${edge('right')}${edge('top')}${edge('bottom')}<diagonal/></border>`
      : this.borders[0]
    const fontId=this.idx(this.fonts,font)
    const borderId=this.idx(this.borders,border)
    const align=`<alignment${s.h?` horizontal="${s.h}"`:''}${s.v?` vertical="${s.v}"`:' vertical="center"'}${s.wrap?' wrapText="1"':''}${s.indent?` indent="${s.indent}"`:''}/>`
    const xf=`<xf numFmtId="0" fontId="${fontId}" fillId="0" borderId="${borderId}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${align}</xf>`
    const id=this.idx(this.xfs,xf);this.cache.set(key,id);return id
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

const CRC_TABLE=(()=>{const t=new Uint32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xEDB88320^(c>>>1):c>>>1;t[n]=c>>>0}return t})()
function crc32(d){let c=0xFFFFFFFF;for(let i=0;i<d.length;i++)c=CRC_TABLE[(c^d[i])&0xFF]^(c>>>8);return(c^0xFFFFFFFF)>>>0}
function zipStored(files){
  const DOS_TIME=0,DOS_DATE=((2026-1980)<<9)|(1<<5)|1
  const parts=[],central=[];let off=0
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
    ch.setUint16(34,0,true);ch.setUint16(36,0,true);ch.setUint32(38,0,true);ch.setUint32(42,off,true)
    central.push(new Uint8Array(ch.buffer),name)
    off+=30+name.length+f.data.length
  }
  const cdSize=central.reduce((n,p)=>n+p.length,0)
  const end=new DataView(new ArrayBuffer(22))
  end.setUint32(0,0x06054b50,true);end.setUint16(4,0,true);end.setUint16(6,0,true)
  end.setUint16(8,files.length,true);end.setUint16(10,files.length,true)
  end.setUint32(12,cdSize,true);end.setUint32(16,off,true);end.setUint16(20,0,true)
  const all=[...parts,...central,new Uint8Array(end.buffer)]
  const out=new Uint8Array(all.reduce((n,p)=>n+p.length,0))
  let pos=0;for(const p of all){out.set(p,pos);pos+=p.length}
  return out
}

function buildXlsx(sheetXml, styles){
  const head='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const files=[
    {name:'[Content_Types].xml',data:enc.encode(head+'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>')},
    {name:'_rels/.rels',data:enc.encode(head+'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>')},
    {name:'xl/workbook.xml',data:enc.encode(head+'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Batch Traceability" sheetId="1" r:id="rId1"/></sheets></workbook>')},
    {name:'xl/_rels/workbook.xml.rels',data:enc.encode(head+'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>')},
    {name:'xl/worksheets/sheet1.xml',data:enc.encode(sheetXml)},
    {name:'xl/styles.xml',data:enc.encode(styles.toXml())},
  ]
  return zipStored(files)
}

// helpers
function fmt12(v){
  const m=/^(\d{1,2}):(\d{2})$/.exec(String(v||'').trim())
  if(!m)return '--'
  const h=parseInt(m[1],10);if(isNaN(h)||h>23)return '--'
  const h12=h%12===0?12:h%12
  return `${String(h12).padStart(2,'0')}:${m[2]} ${h>=12?'PM':'AM'}`
}
const TANK={
  'Attrition-1st-1.6MT':'1st Attrition Mill - 1.6 MT',
  'Attrition-2nd-1.2MT':'2nd Attrition Mill - 1.2 MT',
  'HST-1st-8MT':'HST 1st - 8 MT','HST-2nd-6MT':'HST 2nd - 6 MT',
  'HS-1(6000)':'HS-1 (6000)','HS-2(4000)':'HS-2 (4000)',
  'HS-3(6000)':'HS-3 (6000)','NM(2000)':'NM (2000)',
  'LST1':'LST 1','LST2':'LST 2','LST1/2':'LST 1/2',
  'FST 1/2':'FST 1/2','FST 1':'FST 1','FST 2':'FST 2',
}
const tl=v=>TANK[v]||v||'--'
const sh=v=>(v===''||v==null)?'--':String(v)

// SAMPLE DATA (matches the screenshot batch numbers)
const DATA=[
  {batch_no:'4586',charge_tank:'Attrition-2nd-1.2MT',charge_start:'07:10',charge_stop:'07:25',hs_tank:'Attrition-2nd-1.2MT',hs_start:'07:25',hs_stop:'07:55',lst_tank:'LST1/2',lst_start:'07:55',lst_stop:'08:05',s1_start:'07:55',s1_stop:'08:05',s2_start:'07:55',s2_stop:'08:10',finish_tank:'FST 1/2'},
  {batch_no:'4587',charge_tank:'Attrition-1st-1.6MT',charge_start:'07:15',charge_stop:'07:35',hs_tank:'Attrition-1st-1.6MT',hs_start:'07:35',hs_stop:'08:00',lst_tank:'LST1/2',lst_start:'08:00',lst_stop:'08:15',s1_start:'08:00',s1_stop:'08:10',s2_start:'08:00',s2_stop:'08:10',finish_tank:'FST 1'},
  {batch_no:'4588',charge_tank:'HST-2nd-6MT',        charge_start:'07:30',charge_stop:'08:40',hs_tank:'HST-2nd-6MT',        hs_start:'08:40',hs_stop:'09:10',lst_tank:'LST1/2',lst_start:'09:10',lst_stop:'09:30',s1_start:'09:10',s1_stop:'09:20',s2_start:'09:10',s2_stop:'09:20',finish_tank:'FST 2'},
  {batch_no:'4589',charge_tank:'Attrition-2nd-1.2MT',charge_start:'08:05',charge_stop:'08:20',hs_tank:'Attrition-2nd-1.2MT',hs_start:'08:20',hs_stop:'08:50',lst_tank:'LST1/2',lst_start:'08:50',lst_stop:'09:00',s1_start:'08:50',s1_stop:'09:00',s2_start:'08:50',s2_stop:'09:00',finish_tank:'FST 1/2'},
  {batch_no:'4590',charge_tank:'Attrition-1st-1.6MT',charge_start:'08:15',charge_stop:'08:35',hs_tank:'Attrition-1st-1.6MT',hs_start:'08:35',hs_stop:'09:00',lst_tank:'LST1/2',lst_start:'09:00',lst_stop:'09:15',s1_start:'09:00',s1_stop:'09:05',s2_start:'09:00',s2_stop:'09:10',finish_tank:'FST 1'},
  {batch_no:'4591',charge_tank:'Attrition-2nd-1.2MT',charge_start:'09:10',charge_stop:'09:30',hs_tank:'Attrition-2nd-1.2MT',hs_start:'09:30',hs_stop:'10:00',lst_tank:'LST1/2',lst_start:'10:00',lst_stop:'10:15',s1_start:'10:00',s1_stop:'10:05',s2_start:'09:15',s2_stop:'10:05',finish_tank:'FST 1/2'},
  {batch_no:'4592',charge_tank:'Attrition-1st-1.6MT',charge_start:'09:15',charge_stop:'09:35',hs_tank:'Attrition-1st-1.6MT',hs_start:'09:35',hs_stop:'10:05',lst_tank:'LST1/2',lst_start:'10:05',lst_stop:'10:20',s1_start:'10:05',s1_stop:'10:10',s2_start:'10:05',s2_stop:'10:10',finish_tank:'FST 2'},
  {batch_no:'4593',charge_tank:'Attrition-2nd-1.2MT',charge_start:'10:15',charge_stop:'10:30',hs_tank:'Attrition-2nd-1.2MT',hs_start:'10:30',hs_stop:'10:55',lst_tank:'LST1/2',lst_start:'10:55',lst_stop:'11:10',s1_start:'10:55',s1_stop:'11:00',s2_start:'10:55',s2_stop:'11:00',finish_tank:'FST 1'},
  {batch_no:'4594',charge_tank:'Attrition-1st-1.6MT',charge_start:'10:20',charge_stop:'10:35',hs_tank:'Attrition-1st-1.6MT',hs_start:'10:35',hs_stop:'11:00',lst_tank:'LST1/2',lst_start:'11:00',lst_stop:'11:20',s1_start:'11:00',s1_stop:'11:10',s2_start:'11:00',s2_stop:'11:10',finish_tank:'FST 1/2'},
]
const TOTALS={hs1:'2:30',hs2:'--',hs3:'--',nm:'--'}

// BUILD SHEET
const st=new Styles()
const rowsXml=[]
const merges=[]
let r=0

function pushRow(cellDefs, ht){
  r++
  trackWidths(cellDefs.map(d => d.val))
  const cells=cellDefs.map(d=>cellXml(d.ref,d.val,d.sid)).join('')
  rowsXml.push({ht,cells})
}

// styles (all black & white, no fill)
const sBanner = st.get({bold:true, size:13, border:'thin', h:'left', indent:1})
const sBlankBorder = st.get({border:'thin'})
const sInfo_lbl = st.get({bold:true, size:9, border:'thin', h:'left', indent:1})
const sInfo_val = st.get({size:9, border:'thin', h:'left', indent:1})
const sGrpHdr  = st.get({bold:true, size:9, border:'thin', h:'center', v:'center', wrap:true})
const sSubHdr  = st.get({bold:true, size:9, border:'thin', h:'center', v:'center', wrap:true})
const sData    = st.get({size:9, border:'thin', h:'center', v:'center'})
const sDataBold= st.get({bold:true, size:9, border:'thin', h:'center', v:'center'})
const sTotalHdr= st.get({bold:true, size:9, border:'thin', h:'left', indent:1})
const sTotalVal= st.get({size:9, border:'thin', h:'center'})

// ROW 1: Banner — merged across all cols, skip width tracking for merged text
{
  const defs=[{ref:`A${r+1}`,val:'Shakti Synergetics  -  Batch Operator  |  Batch Traceability Records',sid:sBanner}]
  for(let i=1;i<NCOLS;i++) defs.push({ref:`${colLetter(i)}${r+1}`,val:'',sid:sBlankBorder})
  merges.push(`A${r+1}:${colLetter(NCOLS-1)}${r+1}`)
  // don't trackWidths — banner text is merged and must not inflate col A
  r++
  const cells=defs.map(d=>cellXml(d.ref,d.val,d.sid)).join('')
  rowsXml.push({ht:26,cells})
}

// ROW 2: Info (Date / Checked By / Approved By / Saved At)
{
  const info=[['Date','28-Nov-2026'],['Checked By','Ramesh Jadhav'],['Approved By','Sunil Patil'],['Saved At','28-Nov-2026, 08:15 PM']]
  const defs=[]
  let col=0
  for(const [k,v] of info){
    defs.push({ref:`${colLetter(col)}${r+1}`,val:k,sid:sInfo_lbl})
    defs.push({ref:`${colLetter(col+1)}${r+1}`,val:v,sid:sInfo_val})
    col+=2
  }
  // fill remaining cols (15 total, 8 used)
  while(col<NCOLS){defs.push({ref:`${colLetter(col)}${r+1}`,val:'',sid:sInfo_val});col++}
  pushRow(defs,18)
}

// ROW 3: Group headers (merged)
// Groups: Batch No(1) | Charge In(3) | HS Mixing(3) | Transfer HS-LS(3) | 1st Storage(2) | 2nd Storage(2) | Finish Slurry(1)
{
  const groups=[
    {label:'Batch No.',col:0,span:1},
    {label:'Batch Charge In',col:1,span:3},
    {label:'High Speed Mixing',col:4,span:3},
    {label:'Transfer HS to LS (LST 1/2)',col:7,span:3},
    {label:'1st Storage',col:10,span:2},
    {label:'2nd Storage',col:12,span:2},
    {label:'Finish Slurry',col:14,span:1},
  ]
  const defs=[]
  for(const g of groups){
    defs.push({ref:`${colLetter(g.col)}${r+1}`,val:g.label,sid:sGrpHdr})
    for(let i=1;i<g.span;i++) defs.push({ref:`${colLetter(g.col+i)}${r+1}`,val:'',sid:sBlankBorder})
    if(g.span>1) merges.push(`${colLetter(g.col)}${r+1}:${colLetter(g.col+g.span-1)}${r+1}`)
  }
  pushRow(defs,28)
}

// ROW 4: Sub-headers
{
  const labels=['Batch No.','Tank','Start','Stop','Tank','Start','Stop','Tank','Start','Stop','Start','Stop','Start','Stop','Tank']
  const defs=labels.map((l,i)=>({ref:`${colLetter(i)}${r+1}`,val:l,sid:sSubHdr}))
  pushRow(defs,20)
}

// DATA ROWS
for(const row of DATA){
  const vals=[
    sh(row.batch_no),
    tl(row.charge_tank), fmt12(row.charge_start), fmt12(row.charge_stop),
    tl(row.hs_tank),     fmt12(row.hs_start),     fmt12(row.hs_stop),
    tl(row.lst_tank),    fmt12(row.lst_start),     fmt12(row.lst_stop),
    fmt12(row.s1_start), fmt12(row.s1_stop),
    fmt12(row.s2_start), fmt12(row.s2_stop),
    tl(row.finish_tank),
  ]
  const defs=vals.map((v,i)=>({ref:`${colLetter(i)}${r+1}`,val:v,sid:i===0?sDataBold:sData}))
  pushRow(defs,18)
}

// BLANK ROW
{r++;rowsXml.push({ht:8,cells:''})}

// TOTAL RUNNING HOURS
{
  const defs=[{ref:`A${r+1}`,val:'Total Running Hours',sid:sTotalHdr}]
  for(let i=1;i<NCOLS;i++) defs.push({ref:`${colLetter(i)}${r+1}`,val:'',sid:sBlankBorder})
  merges.push(`A${r+1}:${colLetter(NCOLS-1)}${r+1}`)
  // skip trackWidths — merged, must not inflate col A
  r++
  rowsXml.push({ht:20, cells:defs.map(d=>cellXml(d.ref,d.val,d.sid)).join('')})
}
for(const [lbl,val] of [['HS-1 (6000 Lt.)',TOTALS.hs1],['HS-2 (4000 Lt.)',TOTALS.hs2],['HS-3 (6000 Lt.)',TOTALS.hs3],['NM (2000 Lt.)',TOTALS.nm]]){
  const defs=[
    {ref:`A${r+1}`,val:lbl,sid:sTotalHdr},
    {ref:`B${r+1}`,val:val,sid:sTotalVal},
  ]
  for(let i=2;i<NCOLS;i++) defs.push({ref:`${colLetter(i)}${r+1}`,val:'',sid:sBlankBorder})
  pushRow(defs,18)
}

// ASSEMBLE SHEET XML
const sheetXml='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'+
  '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'+
  '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>'+
  `<dimension ref="A1:${colLetter(NCOLS-1)}${rowsXml.length}"/>`+
  '<sheetViews><sheetView showGridLines="1" workbookViewId="0"/></sheetViews>'+
  '<sheetFormatPr defaultRowHeight="14"/>'+
  `<cols>${computedColXml()}</cols>`+
  `<sheetData>${rowsXml.map((row,i)=>`<row r="${i+1}" ht="${row.ht}" customHeight="1">${row.cells}</row>`).join('')}</sheetData>`+
  (merges.length?`<mergeCells count="${merges.length}">${merges.map(m=>`<mergeCell ref="${m}"/>`).join('')}</mergeCells>`:'')+
  '<pageMargins left="0.3" right="0.3" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>'+
  '<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>'+
  '</worksheet>'

const bytes=buildXlsx(sheetXml,st)
const outPath=join(__dir,'sample-Batch_Traceability_2026-11-28_v7.xlsx')
writeFileSync(outPath,bytes)
console.log('Done:',bytes.length,'bytes ->',outPath)
