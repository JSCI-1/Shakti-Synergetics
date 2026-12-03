import { writeFileSync } from 'fs'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'
const __dir = dirname(fileURLToPath(import.meta.url))

const enc = new TextEncoder()
function xml(s) {
  return String(s ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g,'')
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')
}
const colLetter = i => String.fromCharCode(65+i)
const lineCount = (text,width) => Math.max(1,...String(text??'').split('\n').map(t=>Math.ceil(t.length/(width*0.95))))
const WIDTHS=[48,36,20,20,18,18]; const GRID_COLS=WIDTHS.length
const COLOR={dark:'FF1A1A1A',gold:'FFF0C890',orange:'FFB85C2C',head:'FFF5F0EA',soft:'FFFDF8F4',group:'FFFDF3EE',headText:'FF444444'}
class Styles {
  constructor(){this.fonts=['<font><sz val="11"/><color rgb="FF000000"/><name val="Calibri"/><family val="2"/></font>'];this.fills=['<fill><patternFill patternType="none"/></fill>','<fill><patternFill patternType="gray125"/></fill>'];this.borders=['<border><left/><right/><top/><bottom/><diagonal/></border>'];this.xfs=['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];this.cache=new Map()}
  idx(list,item){const i=list.indexOf(item);if(i>=0)return i;list.push(item);return list.length-1}
  get(s){const key=JSON.stringify(s);const hit=this.cache.get(key);if(hit!==undefined)return hit;const font=`<font>${s.bold?'<b/>':''}<sz val="${s.size??11}"/><color rgb="FF000000"/><name val="Calibri"/><family val="2"/></font>`;const fill=this.fills[0];const edge=n=>`<${n} style="thin"><color rgb="FF000000"/></${n}>`;const border=s.border==='thin'?`<border>${edge('left')}${edge('right')}${edge('top')}${edge('bottom')}<diagonal/></border>`:s.border==='bottomMedium'?`<border><left/><right/><top/><bottom style="medium"><color rgb="FF000000"/></bottom><diagonal/></border>`:this.borders[0];const fontId=this.idx(this.fonts,font);const fillId=this.idx(this.fills,fill);const borderId=this.idx(this.borders,border);const align=`<alignment${s.h?` horizontal="${s.h}"`:''} vertical="${s.v??'center'}"${s.wrap?' wrapText="1"':''}${s.indent?` indent="${s.indent}"`:''}/>`; const xf=`<xf numFmtId="0" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${align}</xf>`;const id=this.idx(this.xfs,xf);this.cache.set(key,id);return id}
  toXml(){const list=(tag,items)=>`<${tag} count="${items.length}">${items.join('')}</${tag}>`;return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'+list('fonts',this.fonts)+list('fills',this.fills)+list('borders',this.borders)+'<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'+list('cellXfs',this.xfs)+'<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'}
}
const NUMERIC=/^-?(0|[1-9]\d{0,14})(\.\d{1,10})?$/
function cellXml(ref,value,style){const v=value===null||value===undefined?'':String(value);if(v==='')return `<c r="${ref}" s="${style}"/>`;if(NUMERIC.test(v))return `<c r="${ref}" s="${style}"><v>${v}</v></c>`;return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`}
function buildSheet(ops,st){
  const rows=[],merges=[];let r=0
  const pushRow=(cells,height)=>{r+=1;rows.push(`<row r="${r}" ht="${height}" customHeight="1">${cells.join('')}</row>`);return r}
  const rowHeight=vals=>Math.max(18,Math.max(1,...vals.map((v,i)=>lineCount(v,WIDTHS[i]??18)))*15+4)
  const spanRow=(text,span,style,first,height)=>{const n=Math.min(Math.max(span,1),GRID_COLS);const cells=[];const rowNo=r+1;for(let i=0;i<n;i++)cells.push(cellXml(`${colLetter(i)}${rowNo}`,i===0?text:'',i===0?first:style));pushRow(cells,height);if(n>1)merges.push(`A${rowNo}:${colLetter(n-1)}${rowNo}`)}
  for(const o of ops){switch(o.op){
    case 'banner':{const s=st.get({fill:COLOR.dark});const f=st.get({bold:true,size:15,fill:COLOR.dark,h:'left',indent:1});spanRow(o.text,GRID_COLS,s,f,30);break}
    case 'sub':{const s=st.get({border:'bottomMedium'});const f=st.get({bold:true,size:12,border:'bottomMedium',h:'left',indent:1});spanRow(o.text,GRID_COLS,s,f,22);break}
    case 'blank':pushRow([],10);break
    case 'info':for(const[k,val]of o.pairs){const a=st.get({bold:true,fill:COLOR.head,border:'thin',wrap:true,h:'left',indent:1});const b=st.get({border:'thin',wrap:true,h:'left',indent:1});const rowNo=r+1;pushRow([cellXml(`A${rowNo}`,k,a),cellXml(`B${rowNo}`,val,b)],rowHeight([k,val]))}break
    case 'title':{const s=st.get({fill:COLOR.soft,border:'thin'});const f=st.get({bold:true,size:12,fill:COLOR.soft,border:'thin',h:'left',indent:1});spanRow(o.text,o.span??4,s,f,24);break}
    case 'group':{const s=st.get({fill:COLOR.group,border:'thin'});const f=st.get({bold:true,fill:COLOR.group,border:'thin',h:'left',indent:1});spanRow(o.text,o.span??4,s,f,20);break}
    case 'head':{const rowNo=r+1;const cells=o.cols.slice(0,GRID_COLS).map((c,i)=>cellXml(`${colLetter(i)}${rowNo}`,c,st.get({bold:true,fill:COLOR.head,border:'thin',wrap:true,h:i<2?'left':'center',indent:i<2?1:0})));pushRow(cells,rowHeight(o.cols));break}
    case 'row':{const rowNo=r+1;const cells=o.cols.slice(0,GRID_COLS).map((c,i)=>cellXml(`${colLetter(i)}${rowNo}`,c,st.get({border:'thin',wrap:true,h:i<2?'left':'center',indent:i<2?1:0})));pushRow(cells,rowHeight(o.cols));break}
  }}
  const cols=WIDTHS.map((w,i)=>`<col min="${i+1}" max="${i+1}" width="${w}" customWidth="1"/>`).join('')
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>'+`<dimension ref="A1:${colLetter(GRID_COLS-1)}${Math.max(r,1)}"/>`+'<sheetViews><sheetView showGridLines="1" workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/>'+`<cols>${cols}</cols><sheetData>${rows.join('')}</sheetData>`+(merges.length?`<mergeCells count="${merges.length}">${merges.map(m=>`<mergeCell ref="${m}"/>`).join('')}</mergeCells>`:'')+`<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>`
}
const CRC_TABLE=(()=>{const t=new Uint32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xEDB88320^(c>>>1):c>>>1;t[n]=c>>>0}return t})()
function crc32(data){let c=0xFFFFFFFF;for(let i=0;i<data.length;i++)c=CRC_TABLE[(c^data[i])&0xFF]^(c>>>8);return(c^0xFFFFFFFF)>>>0}
function zipStored(files){const DOS_TIME=0,DOS_DATE=((2026-1980)<<9)|(1<<5)|1;const parts=[],central=[];let offset=0;for(const f of files){const name=enc.encode(f.name);const crc=crc32(f.data);const lh=new DataView(new ArrayBuffer(30));lh.setUint32(0,0x04034b50,true);lh.setUint16(4,20,true);lh.setUint16(6,0x0800,true);lh.setUint16(8,0,true);lh.setUint16(10,DOS_TIME,true);lh.setUint16(12,DOS_DATE,true);lh.setUint32(14,crc,true);lh.setUint32(18,f.data.length,true);lh.setUint32(22,f.data.length,true);lh.setUint16(26,name.length,true);lh.setUint16(28,0,true);parts.push(new Uint8Array(lh.buffer),name,f.data);const ch=new DataView(new ArrayBuffer(46));ch.setUint32(0,0x02014b50,true);ch.setUint16(4,20,true);ch.setUint16(6,20,true);ch.setUint16(8,0x0800,true);ch.setUint16(10,0,true);ch.setUint16(12,DOS_TIME,true);ch.setUint16(14,DOS_DATE,true);ch.setUint32(16,crc,true);ch.setUint32(20,f.data.length,true);ch.setUint32(24,f.data.length,true);ch.setUint16(28,name.length,true);ch.setUint16(30,0,true);ch.setUint16(32,0,true);ch.setUint16(34,0,true);ch.setUint16(36,0,true);ch.setUint32(38,0,true);ch.setUint32(42,offset,true);central.push(new Uint8Array(ch.buffer),name);offset+=30+name.length+f.data.length}const cdSize=central.reduce((n,p)=>n+p.length,0);const end=new DataView(new ArrayBuffer(22));end.setUint32(0,0x06054b50,true);end.setUint16(4,0,true);end.setUint16(6,0,true);end.setUint16(8,files.length,true);end.setUint16(10,files.length,true);end.setUint32(12,cdSize,true);end.setUint32(16,offset,true);end.setUint16(20,0,true);const all=[...parts,...central,new Uint8Array(end.buffer)];const out=new Uint8Array(all.reduce((n,p)=>n+p.length,0));let pos=0;for(const p of all){out.set(p,pos);pos+=p.length}return out}
function buildXlsx(ops){const styles=new Styles();const sheet=buildSheet(ops,styles);const head='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';const files=[{name:'[Content_Types].xml',data:enc.encode(head+'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>')},{name:'_rels/.rels',data:enc.encode(head+'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>')},{name:'xl/workbook.xml',data:enc.encode(head+'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Report" sheetId="1" r:id="rId1"/></sheets></workbook>')},{name:'xl/_rels/workbook.xml.rels',data:enc.encode(head+'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>')},{name:'xl/worksheets/sheet1.xml',data:enc.encode(sheet)},{name:'xl/styles.xml',data:enc.encode(styles.toXml())}];return zipStored(files)}

// ── HELPER: 24h "HH:mm" -> "hh:mm AM/PM"
function fmt12(v) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v||'').trim())
  if (!m) return v||'--'
  const h = parseInt(m[1],10); if(isNaN(h)||h<0||h>23) return String(v)
  const h12 = h%12===0?12:h%12
  return `${String(h12).padStart(2,'0')}:${m[2]} ${h>=12?'PM':'AM'}`
}
const show = v => (v===''||v===null||v===undefined)?'--':String(v)

// TANK labels matching the UI
const TANK_LABELS = {
  'Attrition-1st-1.6MT':'1st Attrition Mill - 1.6 MT',
  'Attrition-2nd-1.2MT':'2nd Attrition Mill - 1.2 MT',
  'HST-1st-8MT':'HST 1st - 8 MT','HST-2nd-6MT':'HST 2nd - 6 MT',
  'HS-1(6000)':'HS-1 (6000)','HS-2(4000)':'HS-2 (4000)',
  'HS-3(6000)':'HS-3 (6000)','NM(2000)':'NM (2000)',
  'LST1':'LST 1','LST2':'LST 2','LST1/2':'LST 1/2',
  'FST 1/2':'FST 1/2','FST 1':'FST 1','FST 2':'FST 2',
}
const tankLabel = v => TANK_LABELS[v]||v||'--'

// ════════════════════════════════════════════
// SAMPLE DATA — mirrors the UI table exactly
// ════════════════════════════════════════════
const SAMPLE_ROWS = [
  {
    batch_no:'4433',
    charge_tank:'HST-1st-8MT', charge_start:'14:00', charge_stop:'14:30',
    hs_tank:'HS-1(6000)',       hs_start:'14:35',     hs_stop:'15:45',
    lst_tank:'LST1',            lst_start:'15:50',    lst_stop:'16:10',
    s1_start:'16:15', s1_stop:'17:30',
    s2_start:'',      s2_stop:'',
    finish_tank:'FST 1/2',      finish_start:'17:35', finish_stop:'18:00',
  },
  {
    batch_no:'4434',
    charge_tank:'Attrition-2nd-1.2MT', charge_start:'16:30', charge_stop:'17:00',
    hs_tank:'HS-3(6000)',               hs_start:'17:05',     hs_stop:'18:20',
    lst_tank:'LST2',                    lst_start:'18:25',    lst_stop:'18:40',
    s1_start:'18:45', s1_stop:'19:50',
    s2_start:'',      s2_stop:'',
    finish_tank:'FST 1',                finish_start:'19:55', finish_stop:'20:20',
  },
  {
    batch_no:'4435',
    charge_tank:'HST-2nd-6MT', charge_start:'20:00', charge_stop:'20:35',
    hs_tank:'HS-2(4000)',       hs_start:'20:40',     hs_stop:'22:05',
    lst_tank:'LST1/2',          lst_start:'22:10',    lst_stop:'22:25',
    s1_start:'22:30', s1_stop:'23:45',
    s2_start:'',      s2_stop:'',
    finish_tank:'FST 2',        finish_start:'23:50', finish_stop:'00:10',
  },
]
const SAMPLE_TOTALS = { hs1:'1:45', hs2:'1:10', hs3:'1:55', nm:'' }

// ════════════════════════════════════════════
// BUILD OPS — UI table structure reproduced
// ════════════════════════════════════════════
function buildTraceability() {
  const ops = []
  ops.push({ op:'banner', text:'Shakti Synergetics - Batch Operator' })
  ops.push({ op:'sub',    text:'Batch Traceability Records' })
  ops.push({ op:'blank' })
  ops.push({ op:'info', pairs:[
    ['Date',        '28-Nov-2026'],
    ['Checked By',  'Ramesh Jadhav'],
    ['Approved By', 'Sunil Patil'],
    ['Saved At',    '28-Nov-2026, 08:15 PM'],
  ]})
  ops.push({ op:'blank' })

  // The UI has one wide row per batch with 17 columns (Batch No + 16 fields).
  // The xlsx grid is 6 columns, so we split the UI table into 3 logical groups,
  // each using all 6 columns, with Batch No. repeated in col A of each group.
  // This is exactly how you would read the report left-to-right on paper.

  // ── GROUP 1: Batch Charge In  &  High Speed Mixing ─────────────────────────
  // UI cols: Batch No. | Charge Tank | Charge Start | Charge Stop | HS Tank | HS Start | HS Stop
  // Group A (cols 1-6): Batch No. | Charge Tank | Charge Start | Charge Stop | HS Tank | HS Start
  ops.push({ op:'title', text:'Batch Charge In  &  High Speed Mixing', span:6 })
  ops.push({ op:'group', text:'Part 1 of 3  -  Charge In tank / start / stop  then  HS Mixing tank / start', span:6 })
  ops.push({ op:'head', cols:['Batch No.', 'Charge In Tank', 'Charge Start', 'Charge Stop', 'HS Mixing Tank', 'HS Start'] })
  for (const r of SAMPLE_ROWS) {
    ops.push({ op:'row', cols:[
      show(r.batch_no),
      tankLabel(r.charge_tank), fmt12(r.charge_start), fmt12(r.charge_stop),
      tankLabel(r.hs_tank),     fmt12(r.hs_start),
    ]})
  }
  ops.push({ op:'blank' })

  // Group B: HS Stop (continuation of group 1, one column)
  ops.push({ op:'title', text:'High Speed Mixing  -  Stop Time', span:2 })
  ops.push({ op:'head', cols:['Batch No.', 'HS Stop'] })
  for (const r of SAMPLE_ROWS) {
    ops.push({ op:'row', cols:[show(r.batch_no), fmt12(r.hs_stop)] })
  }
  ops.push({ op:'blank' })

  // ── GROUP 2: Transfer HS to LS  &  1st Storage ─────────────────────────────
  // UI cols: LST Tank | LST Start | LST Stop | 1st Storage Start | 1st Storage Stop
  ops.push({ op:'title', text:'Transfer HS to LS  &  1st Storage', span:6 })
  ops.push({ op:'group', text:'Part 2 of 3  -  LST tank / start / stop  then  1st Storage start / stop', span:6 })
  ops.push({ op:'head', cols:['Batch No.', 'LST Tank', 'Transfer Start', 'Transfer Stop', '1st Storage Start', '1st Storage Stop'] })
  for (const r of SAMPLE_ROWS) {
    ops.push({ op:'row', cols:[
      show(r.batch_no),
      tankLabel(r.lst_tank), fmt12(r.lst_start), fmt12(r.lst_stop),
      fmt12(r.s1_start),     fmt12(r.s1_stop),
    ]})
  }
  ops.push({ op:'blank' })

  // ── GROUP 3: 2nd Storage  &  Finish Slurry ─────────────────────────────────
  // UI cols: 2nd Storage Start | 2nd Storage Stop | Finish Tank | Finish Start | Finish Stop
  ops.push({ op:'title', text:'2nd Storage  &  Finish Slurry', span:6 })
  ops.push({ op:'group', text:'Part 3 of 3  -  2nd Storage start / stop  then  Finish tank / start / stop', span:6 })
  ops.push({ op:'head', cols:['Batch No.', '2nd Storage Start', '2nd Storage Stop', 'Finish Tank', 'Finish Start', 'Finish Stop'] })
  for (const r of SAMPLE_ROWS) {
    ops.push({ op:'row', cols:[
      show(r.batch_no),
      fmt12(r.s2_start)||'--', fmt12(r.s2_stop)||'--',
      tankLabel(r.finish_tank), fmt12(r.finish_start), fmt12(r.finish_stop),
    ]})
  }
  ops.push({ op:'blank' })

  // ── Total Running Hours ──────────────────────────────────────────────────────
  ops.push({ op:'title', text:'Total Running Hours', span:2 })
  ops.push({ op:'head',  cols:['Tank', 'Total Hours'] })
  ops.push({ op:'row',   cols:['HS-1 (6000 Lt.)', SAMPLE_TOTALS.hs1||'--'] })
  ops.push({ op:'row',   cols:['HS-2 (4000 Lt.)', SAMPLE_TOTALS.hs2||'--'] })
  ops.push({ op:'row',   cols:['HS-3 (6000 Lt.)', SAMPLE_TOTALS.hs3||'--'] })
  ops.push({ op:'row',   cols:['NM (2000 Lt.)',    SAMPLE_TOTALS.nm||'--']  })
  ops.push({ op:'blank' })

  return ops
}

const bytes = buildXlsx(buildTraceability())
const path = join(__dir, 'sample-Batch_Traceability_2026-11-28_v2.xlsx')
writeFileSync(path, bytes)
console.log('Done:', bytes.length, 'bytes ->', path)

