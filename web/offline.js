// Browser-only workbook support (used by the GitHub Pages demo, and for straight-tube sheets everywhere):
// reads arch / straight-tube sheets and writes straight-tube sheets with SheetJS, no server needed.
const CTR_DEFAULT = ['NUT30/10M8', 'GUY200', 'STRAP20/340', 'IPV-RED', 'IPV-BLUE', 'EVF', 'EVM', 'OPV', 'VELCRO100/360LOOP', 'STRAP40/620', 'CARMO-S', 'CARMO-D'];
const FOOT_DEFAULT = ['NUT30/10M8', 'STRAP20/340', 'IPV-RED', 'IPV-BLUE', 'OPV', 'VELCRO100/360LOOP', 'VELCRO50/530LOOP', 'LABEL43/80'];

let xl = null;
async function sheetjs() {
  if (xl) return xl;
  if (!window.XLSX) await new Promise((res, rej) => { const s = document.createElement('script'); s.src = './vendor/xlsx.full.min.js'; s.onload = res; s.onerror = () => rej(new Error('could not load the spreadsheet library')); document.head.appendChild(s); });
  return (xl = window.XLSX);
}

const clean = (v) => { if (v == null) return null; if (typeof v === 'string') { v = v.trim(); return v || null; } return v; };
const num = (v) => { v = clean(v); if (typeof v === 'number') return v; if (typeof v === 'string') { const n = parseFloat(v.replace(',', '.')); return Number.isFinite(n) ? n : null; } return null; };
function fmtTime(v) {
  v = clean(v); if (v == null) return '00:00';
  if (typeof v === 'number') { const mins = Math.round(v < 1 ? v * 24 * 60 : v * 60); return String(Math.floor(mins / 60) % 12).padStart(2, '0') + ':' + String(mins % 60).padStart(2, '0'); }
  const m = String(v).match(/^(\d{1,2}):(\d{2})/); return m ? String(+m[1] % 12).padStart(2, '0') + ':' + m[2] : '00:00';
}
const cell = (ws, r, c) => { const x = ws[XLSX.utils.encode_cell({ r: r - 1, c: c - 1 })]; return x ? x.v : null; };

function parseStraight(ws, title) {
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null, raw: true });
  const t = { kind: 'straight', sheet: title.slice(0, 31), name: clean(rows[0] && rows[0][1]) || title, length: num(rows[1] && rows[1][1]) || 6000, tube: num(rows[2] && rows[2][1]) || 200, items: [] };
  for (let i = 6; i < rows.length; i++) {
    const r = rows[i]; if (!r || !clean(r[0])) continue;
    const from = String(r[1] || '').toUpperCase(), cap = num(r[8]) || (from.includes('CAP') ? (from.includes('LEFT') ? -1 : 1) : 0);
    const spin = num(r[5]) || 0, deg = ((spin % 360) + 360) % 360, tot = Math.round(deg * 2);
    const it = { set: from.includes('RIGHT') ? 'FOOT' : 'CTR', dist: num(r[2]) || 0, hour: cap ? ((num(r[3]) || 0) % 12) : ((Math.round(num(r[3]) || 0) % 12 + 12) % 12), type: String(r[0]).trim(),
      dir: String(Math.floor(tot / 60) % 12).padStart(2, '0') + ':' + String(tot % 60).padStart(2, '0'), mirror: clean(r[6]) || 'No' };
    if (cap) it.face = cap < 0 ? 'capL' : 'capR';
    t.items.push(it);
  }
  return t;
}

function parseArch(ws, title) {
  const COLS = { F: 6, G: 7, H: 8, I: 9, J: 10, K: 11, L: 12, M: 13, N: 14, O: 15, P: 16, Q: 17, R: 18 };
  const range = XLSX.utils.decode_range(ws['!ref'] || 'A1:A1'), last = range.e.r + 1;
  const t = { sheet: title.slice(0, 31), name: clean(cell(ws, 2, 1)) || title, width: num(cell(ws, 2, 2)) || 4000, height: num(cell(ws, 2, 3)) || 3000, tube: num(cell(ws, 2, 4)) || 200, cuts: [], items: [] };
  let g = null, m = null;
  for (let r = 3; r <= last; r++) {
    const f = num(cell(ws, r, COLS.F)); if (f != null) t.cuts.push(f);
    const h = num(cell(ws, r, COLS.H)), g0 = num(cell(ws, r, COLS.G));
    if (g == null) { g = g0 != null ? g0 : 0; if (h != null && r === 3 && g0 == null) g = h; } else g += h || 0;
    const ctype = clean(cell(ws, r, COLS.J));
    if (ctype) t.items.push({ set: 'CTR', dist: Math.round(g * 1000) / 1000, hour: Math.trunc(num(cell(ws, r, COLS.I)) || 0) % 12, type: String(ctype), dir: fmtTime(cell(ws, r, COLS.K)), mirror: clean(cell(ws, r, COLS.L)) || 'No' });
    const n = num(cell(ws, r, COLS.N)); m = m == null ? (n || 0) : m + (n || 0);
    const ftype = clean(cell(ws, r, COLS.P));
    if (ftype) t.items.push({ set: 'FOOT', dist: Math.round(m * 1000) / 1000, hour: Math.trunc(num(cell(ws, r, COLS.O)) || 0) % 12, type: String(ftype), dir: fmtTime(cell(ws, r, COLS.Q)), mirror: clean(cell(ws, r, COLS.R)) || 'No' });
  }
  return t;
}

// -> { straight: [...], arch: { tubes, ctrNames, footNames } | null }
export async function readWorkbook(buf) {
  await sheetjs();
  const wb = XLSX.read(buf, { type: 'array' });
  const straight = [], archTubes = [];
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    if (String(cell(ws, 1, 1) || '').trim().toUpperCase() === 'NAME' && String(cell(ws, 6, 1) || '').trim().toUpperCase() === 'TYPE') straight.push(parseStraight(ws, name));
    else if (String(cell(ws, 1, 2) || '').trim().toLowerCase() === 'width') archTubes.push(parseArch(ws, name));
  }
  return { straight, arch: archTubes.length ? { tubes: archTubes, ctrNames: CTR_DEFAULT, footNames: FOOT_DEFAULT, source: '' } : null };
}

// straight tubes -> .xlsx download (same layout as server.py export_straight)
export async function downloadStraight(tubes, fileName) {
  await sheetjs();
  const wb = XLSX.utils.book_new();
  for (const t of tubes) {
    const L = +t.length;
    const aoa = [['NAME', t.name], ['LENGTH', L], ['DIAMETER', +t.tube], ['MIRROR AT', L / 2], [], ['TYPE', 'FROM', 'DISTANCE', 'HOUR', 'DIRECTION', 'SPIN DEG', 'MIRROR', 'X FROM LEFT', 'CAP']];
    const items = [...t.items].sort((a, b) => (a.face ? 1 : 0) - (b.face ? 1 : 0) || (a.set !== 'CTR') - (b.set !== 'CTR') || (a.set === 'CTR' ? a.dist - b.dist : b.dist - a.dist));
    for (const it of items) {
      const m = String(it.dir || '0:00').match(/^\s*(\d+)\s*:\s*(\d+)/), spin = m ? (+m[1] % 12) * 30 + +m[2] * 0.5 : 0;
      const d = Math.round(+it.dist * 1000) / 1000, cap = it.face === 'capL' ? -1 : it.face === 'capR' ? 1 : 0;
      aoa.push([it.type, (cap ? 'CAP ' : '') + (it.set === 'CTR' ? 'LEFT' : 'RIGHT'), d, cap ? Math.round(((+it.hour % 12) + 12) % 12 * 1000) / 1000 : ((Math.trunc(+it.hour) % 12) + 12) % 12, String(it.dir || '0:00'), spin, it.mirror, cap < 0 ? 0 : cap > 0 ? L : Math.round((it.set === 'CTR' ? d : L - d) * 1000) / 1000, cap]);
    }
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), String(t.sheet).replace(/[\\/*?:[\]]/g, '_').slice(0, 31));
  }
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const name = (String(fileName || 'FMPT_straight_tubes').replace(/[^A-Za-z0-9_.-]+/g, '_')) + '_' + stamp + '.xlsx';
  XLSX.writeFile(wb, name);
  return name;
}
