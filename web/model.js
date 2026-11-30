// Geometry + sheet-semantics engine for the FMPT inflated arch tube.
// Mirrors what the Grasshopper definition does with the Excel sheet, so the
// numbers placed here give the same hardware planes in Rhino.
//
//  * The base curve is a catenary  y = (a+H) - a*cosh(x/a),  crown at x = 0.
//    It is the 12 o'clock (outer) line of the tube.
//  * Panel cuts sit at arc lengths E_i = cumulative(F_i) from the crown.
//  * The "curve ruler" for hardware is the POLYLINE through the cut points
//    (crown vertex = (0, y of first cut)), measured from the crown. FOOT
//    positions are measured from the far (last-cut) end of that polyline.
//  * A hardware plane sits on the tube surface at the clock hour h (0 = outward,
//    3 = +Z, 6 = inward, 9 = -Z).  Plane: x = tangent toward the crown,
//    z = outward surface normal, y = z cross x.  Direction (Time) spins the plane
//    about z (30 deg per hour, 0.5 deg per minute).
//  * Mirror: Yes = both legs, No = reference leg only, Opposite = far leg only
//    (assumption; not yet exercised by the Grasshopper file).

export const HOURS = 12;

export function solveA(B, H) {
  // Newton on f(a) = a(cosh(B/2a)-1) - H, same start as the sheet / GH script.
  let a = (B * B) / (8 * H);
  for (let i = 0; i < 60; i++) {
    const u = B / (2 * a);
    if (u > 650) { a *= 2; continue; }
    const c = Math.cosh(u), s = Math.sinh(u);
    const f = a * (c - 1) - H;
    const fp = (c - 1) - u * s;
    const an = a - f / fp;
    if (!isFinite(an) || an <= 0) break;
    if (Math.abs(an - a) < 1e-10) { a = an; break; }
    a = an;
  }
  return a;
}

export function catenary(B, H) {
  const a = solveA(B, H);
  const arcTotal = 2 * a * Math.sinh(B / (2 * a));
  return { a, arcTotal, halfArc: arcTotal / 2 };
}

// point on the catenary at arc length s from the crown, left leg (x <= 0)
export function catPoint(cat, H, s) {
  const x = cat.a * Math.asinh(s / cat.a);
  return { x: -x, y: (cat.a + H) - cat.a * Math.cosh(x / cat.a) };
}

// minutes-of-hour clock string <-> degrees
export function timeToDeg(t) {
  if (t == null) return 0;
  if (typeof t === 'number') return t;
  const m = String(t).trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m) return 0;
  return (parseInt(m[1], 10) % 12) * 30 + parseInt(m[2], 10) * 0.5;
}
export function degToTime(d) {
  d = ((d % 360) + 360) % 360;
  const tot = Math.round(d * 2); // half-degree = 1 minute
  const h = Math.floor(tot / 60) % 12, m = tot % 60;
  return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
}

// Grasshopper builds the 12 o'clock polyline through the cut points and then
// on to the curve's true foot (+-B/2, 0). The tube is trimmed where the inner
// (6 o'clock) line - that last chord offset inward by D - reaches the ground.
// Returns {x, y, t} : the end point Q on the last chord V -> Foot.
export function groundCutPoint(V, B, D) {
  const F = { x: -B / 2, y: 0 };
  const dx = Math.abs(F.x - V.x), dy = V.y - F.y;
  const len = Math.hypot(dx, dy) || 1;
  const qy = D * (dx / len);
  let t = dy > 0 ? (V.y - qy) / dy : 0;
  t = Math.max(0, Math.min(1, t));
  return { x: V.x + (F.x - V.x) * t, y: V.y + (F.y - V.y) * t, t };
}

export function buildTube(p) {
  if (p.kind === 'straight') return buildStraight(p);
  const H = p.height, B = p.width, D = p.tube;
  const cat = catenary(B, H);
  const cuts = []; // cumulative arc length of every cut (E)
  let e = 0;
  for (const f of p.cuts) { e += f; cuts.push(e); }
  // cuts must stay on the catenary and clear of the ground end; later ones are ignored
  const usable = [];
  for (const c of cuts) {
    const q = catPoint(cat, H, Math.min(c, cat.halfArc));
    if (c <= cat.halfArc + 1e-6 && q.y > D * 1.05) usable.push(c); else break;
  }
  const pts = usable.map((c) => catPoint(cat, H, c));
  const lastV = pts.length ? pts[pts.length - 1] : catPoint(cat, H, 0);
  const endQ = groundCutPoint(lastV, B, D);
  const status = cuts.map((c) => (usable.includes(c) ? 'OK' : c > cat.halfArc + 1e-6 ? 'TRUNCATED' : 'PAST-GROUND-CUT'));
  pts.push({ x: endQ.x, y: endQ.y }); // ground-cut end of the tube
  const verts = [];
  if (pts.length) verts.push({ x: 0, y: pts[0].y });
  for (const q of pts) verts.push({ x: q.x, y: q.y });
  const cum = [0];
  for (let i = 1; i < verts.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(verts[i].x - verts[i - 1].x, verts[i].y - verts[i - 1].y));
  }
  return { ...cat, H, B, D, r: D / 2, cuts, endQ, status, verts, cum, total: cum[cum.length - 1] || 0 };
}

// A straight horizontal tube: the same ruler model with a single straight run. The LEFT end is the
// 'crown' end of the ruler (distances from the left end = set CTR, from the right end = set FOOT),
// the tube lies along +X and its top (12 o'clock) line is at height D. Mirror = reflect across the
// mid-length plane x = length/2.
export function buildStraight(p) {
  const D = p.tube, len = p.length;
  return {
    straight: true, nsign: -1, mirrorX: len / 2, a: 1, arcTotal: len, halfArc: len, H: D * 2, B: len, D, r: D / 2,
    cuts: [], endQ: { x: len, y: D }, status: [], verts: [{ x: 0, y: D }, { x: len, y: D }], cum: [0, len], total: len,
  };
}
export function emptyStraight(name = 'STRAIGHT-1') {
  return { kind: 'straight', sheet: name, name, length: 6000, tube: 200, items: [] };
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// ruler point at distance L from the crown. Returns the 12-o'clock point,
// tangent toward the crown (tc) and outward in-plane normal (n).
export function rulerAt(T, L) {
  const v = T.verts;
  if (v.length < 2) return null;
  let Lc = Math.max(0, Math.min(L, T.total));
  let k = 0;
  while (k < v.length - 2 && T.cum[k + 1] < Lc) k++;
  const seg = T.cum[k + 1] - T.cum[k] || 1;
  const f = (Lc - T.cum[k]) / seg;
  const P = [v[k].x + (v[k + 1].x - v[k].x) * f, v[k].y + (v[k + 1].y - v[k].y) * f, 0];
  const tc = norm([v[k].x - v[k + 1].x, v[k].y - v[k + 1].y, 0]);
  const sg = T.nsign || 1, n = [-tc[1] * sg, tc[0] * sg, 0];
  return { P, tc, n, seg: k, L: Lc, clamped: Lc !== L };
}

// frame of a hardware item on the left (reference) leg
export function surfaceFrame(T, L, hour, spinDeg = 0) {
  const R = rulerAt(T, L);
  if (!R) return null;
  const th = (hour * 30 * Math.PI) / 180;
  const ez = [0, 0, 1];
  const zax = add(mul(R.n, Math.cos(th)), mul(ez, Math.sin(th)));
  const o = add(sub(R.P, mul(R.n, T.r)), mul(zax, T.r));
  let x = R.tc, y = cross(zax, x);
  if (spinDeg) {
    const s = (spinDeg * Math.PI) / 180;
    const xs = add(mul(x, Math.cos(s)), mul(y, Math.sin(s)));
    x = xs; y = cross(zax, x);
  }
  return { o, x, y, z: zax, L: R.L, clamped: R.clamped };
}

export function mirrorFrame(f, T) {
  const mx = (T && T.mirrorX) || 0;
  const m = (v) => [-v[0], v[1], v[2]], mp = (v) => [2 * mx - v[0], v[1], v[2]];
  const z = m(f.z), x = m(f.x);
  return { o: mp(f.o), x, y: cross(z, x), z, L: f.L, mirrored: true };
}

// Positions of an item along the ruler from the crown
export function itemL(T, item) {
  if (item.face) return item.face === 'capR' ? T.total : 0;
  return item.set === 'FOOT' ? T.total - item.dist : item.dist;
}

// ---- end caps (straight tubes): dist = radius from the cap centre, hour = clock angle on the cap (0 = top, 3 = +Z),
// the plane z points out of the cap along the tube axis, x (spin 0) points to 12 o'clock
export function capFrame(T, it) {
  const sg = it.face === 'capR' ? 1 : -1, th = ((it.hour || 0) * 30 * Math.PI) / 180, cy = T.D - T.r;
  const rho = Math.max(0, Math.min(it.dist, T.r)), xc = sg > 0 ? T.total : 0;
  const z = [sg, 0, 0], o = [xc, cy + rho * Math.cos(th), rho * Math.sin(th)];
  let x = [0, 1, 0], y = cross(z, x);
  const s = (timeToDeg(it.dir) * Math.PI) / 180;
  if (s) { x = add(mul(x, Math.cos(s)), mul(y, Math.sin(s))); y = cross(z, x); }
  return { o, x, y, z, L: xc };
}
export function capLocate(T, p, face) {
  const cy = T.D - T.r, dy = p[1] - cy, dz = p[2];
  const rad = Math.min(T.r, Math.hypot(dy, dz));
  const deg = (((Math.atan2(dz, dy) * 180) / Math.PI) % 360 + 360) % 360;
  const hour = (Math.round(deg / 7.5) * 0.25) % 12;
  return { face, rad, hour };
}

// all frames an item produces (1 or 2)
export function itemFrames(T, item) {
  const L = itemL(T, item);
  const f = item.face ? capFrame(T, item) : surfaceFrame(T, L, ((item.hour % 12) + 12) % 12, timeToDeg(item.dir));
  if (!f) return [];
  const out = [];
  if (item.mirror === 'Yes') { out.push({ ...f, leg: 'L' }); out.push({ ...mirrorFrame(f, T), leg: 'R' }); }
  else if (item.mirror === 'Opposite') out.push({ ...mirrorFrame(f, T), leg: 'R' });
  else out.push({ ...f, leg: 'L' });
  return out;
}

// closest ruler position (from crown) + hour for a world point on the left leg
export function locate(T, p) {
  const v = T.verts;
  let best = null;
  for (let k = 0; k < v.length - 1; k++) {
    const ax = v[k].x, ay = v[k].y, bx = v[k + 1].x, by = v[k + 1].y;
    const dx = bx - ax, dy = by - ay;
    const l2 = dx * dx + dy * dy || 1;
    let t = ((p[0] - ax) * dx + (p[1] - ay) * dy) / l2;
    // distance from the segment's centre line (outer line pulled in by r)
    const len = Math.sqrt(l2);
    const sg = T.nsign || 1, tc = [-dx / len, -dy / len], n = [-tc[1] * sg, tc[0] * sg];
    const cx = ax + dx * Math.max(0, Math.min(1, t)) - n[0] * T.r;
    const cy = ay + dy * Math.max(0, Math.min(1, t)) - n[1] * T.r;
    const d = Math.hypot(p[0] - cx, p[1] - cy);
    if (!best || d < best.d) best = { d, k, t: Math.max(0, Math.min(1, t)), len, n, cx, cy };
  }
  if (!best) return null;
  const L = T.cum[best.k] + best.t * best.len;
  const vx = p[0] - best.cx, vy = p[1] - best.cy, vz = p[2];
  const th = Math.atan2(vz, vx * best.n[0] + vy * best.n[1]);
  const hour = ((Math.round(((th * 180) / Math.PI) / 30) % 12) + 12) % 12;
  return { L, hour };
}

// ------- sheet-state helpers -------
export function emptyTube(name = 'NEW-TUBE') {
  return { sheet: name, name, width: 4000, height: 3000, tube: 200, cuts: [127, 253.6, 261.7, 271, 282.9, 299.6, 322.4, 354.9, 405.1, 499.4], items: [] };
}

// items: { id, set:'CTR'|'FOOT', dist (mm from anchor), hour, type, dir:'HH:MM', mirror }
export function sortedItems(items, set) {
  return items.filter((i) => i.set === set).sort((a, b) => a.dist - b.dist);
}

export function bom(items) {
  const m = {};
  for (const i of items) {
    const n = i.mirror === 'Yes' ? 2 : 1;
    m[i.type] = (m[i.type] || 0) + n;
  }
  return m;
}
