// Compares the JS engine with ground truth captured from the live Grasshopper
// definition (planes, 12-o'clock polyline). Usage: node validate_vs_gh.mjs truth.json
import fs from 'node:fs';
import { buildTube, itemFrames, timeToDeg } from '../web/model.js';

const truth = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const rows = truth.DATA; // each entry = one sheet row (cells as strings)
const num = (s) => (s === '' || s == null ? NaN : parseFloat(s));
const hdr = rows[0];
const r1 = rows[1];
const p = { width: num(r1[1]), height: num(r1[2]), tube: num(r1[3]), cuts: [], items: [] };
const OFFSET = 5898; // GH moves the 3D copy by this much in X

for (const r of rows.slice(2)) {
  const f = num(r[5]);
  if (!isNaN(f)) p.cuts.push(f);
}
let g = 0, m = 0, hasM = false;
rows.slice(2, 14).forEach((r) => {
  if (r[9]) p.items.push({ set: 'CTR', dist: num(r[6]), hour: num(r[8]) || 0, type: r[9], dir: r[10] || '00:00', mirror: r[11] });
  if (r[15]) p.items.push({ set: 'FOOT', dist: num(r[12]), hour: num(r[14]) || 0, type: r[15], dir: r[16] || '00:00', mirror: r[17] });
});
const T = buildTube(p);
console.log('tube', p.width, p.height, p.tube, 'cuts', p.cuts.length, 'ruler total', T.total.toFixed(2));

// 12 line (left leg) – GH list runs from the last cut to the crown
const line = truth['12 line'][0].pts;
let maxd = 0;
const mine = [...T.verts].reverse();
mine.forEach((v, i) => {
  const d = Math.hypot(v.x - line[i][0], v.y - line[i][1]);
  maxd = Math.max(maxd, d);
});
console.log('12-line vertex max deviation (mm):', maxd.toFixed(3), 'verts', mine.length, 'gh', line.length);

function cmp(label, items, planes) {
  let worstO = 0, worstX = 0, worstY = 0;
  items.forEach((it, i) => {
    const fr = itemFrames(T, { ...it, mirror: 'No' })[0];
    const pl = planes[i] && planes[i][0];
    if (!fr || !pl) { console.log(label, i, 'missing'); return; }
    const o = [pl.o[0] - OFFSET, pl.o[1], pl.o[2]];
    const dO = Math.hypot(fr.o[0] - o[0], fr.o[1] - o[1], fr.o[2] - o[2]);
    const dX = Math.hypot(fr.x[0] - pl.x[0], fr.x[1] - pl.x[1], fr.x[2] - pl.x[2]);
    const dY = Math.hypot(fr.y[0] - pl.y[0], fr.y[1] - pl.y[1], fr.y[2] - pl.y[2]);
    worstO = Math.max(worstO, dO); worstX = Math.max(worstX, dX); worstY = Math.max(worstY, dY);
    if (dO > 0.5 || dX > 0.02 || dY > 0.02) console.log(' ', label, i, it.type, 'dist', it.dist, 'hour', it.hour, 'dO', dO.toFixed(2), 'dX', dX.toFixed(3), 'dY', dY.toFixed(3));
  });
  console.log(label, items.length, 'items; worst origin dev', worstO.toFixed(3), 'mm; axis dev x', worstX.toFixed(3), 'y', worstY.toFixed(3));
}
cmp('set1', p.items.filter((i) => i.set === 'CTR'), truth['planes rotated'] || truth.planes);
cmp('set2', p.items.filter((i) => i.set === 'FOOT'), truth['planes 2 rotated'] || truth['planes 2']);
