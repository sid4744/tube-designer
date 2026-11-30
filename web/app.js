import { buildTube, emptyTube, emptyStraight, bom, timeToDeg, degToTime, itemL } from './model.js';
import { CATALOG, fallbackSpec, loadBlocks, renderThumbs } from './hardware.js';
import { View3D } from './view3d.js';
import { Unroll } from './unroll.js';
import { icon } from './icons.js';
import { readWorkbook, downloadStraight } from './offline.js';

const $ = (s, r = document) => r.querySelector(s);
const hex = (n) => '#' + n.toString(16).padStart(6, '0');
const fmt = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : '–');

const S = { tubes: [], straight: [], ws: 'arch', active: 0, sel: null, tool: null, ctrNames: [], footNames: [], source: '', filter: 'all', snap: 1, seam: false, q: '' };
let nextId = 1, history = [], hIdx = -1, view, unroll, T = null, thumbs = {};
const list = () => (S.ws === 'straight' ? S.straight : S.tubes);
const tube = () => list()[S.active];
const isStraight = () => S.ws === 'straight';
const allNames = () => [...new Set([...S.ctrNames, ...S.footNames])]; // every part can be measured from the crown or from the foot
const item = (id) => tube().items.find((i) => i.id === id);

// --------------------------------------------------------------------------- state helpers
function adopt(data) {
  S.tubes = data.tubes.map((t) => ({ ...t, items: t.items.map((i) => ({ ...i, id: nextId++ })) }));
  S.ctrNames = data.ctrNames; S.footNames = data.footNames;
  { const u = [...new Set([...data.ctrNames, ...data.footNames])]; S.ctrNames = u; S.footNames = u; } S.source = data.source; S.active = 0; S.sel = null; S.tool = null;
  history = []; hIdx = -1; commit(true);
}
function snapshot() { return JSON.stringify({ tubes: S.tubes, straight: S.straight, ws: S.ws, active: S.active }); }
function commit(initial) {
  const s = snapshot();
  if (history[hIdx] === s) return;
  history = history.slice(0, hIdx + 1); history.push(s); hIdx = history.length - 1;
  if (history.length > 120) { history.shift(); hIdx--; }
  try { localStorage.setItem('tubeDesigner.v1', JSON.stringify({ tubes: S.tubes, straight: S.straight, ws: S.ws, active: S.active, source: S.source, at: Date.now() })); } catch {}
  $('#btnUndo').disabled = hIdx <= 0; $('#btnRedo').disabled = hIdx >= history.length - 1;
}
function restore(i) {
  hIdx = i; const o = JSON.parse(history[i]); S.tubes = o.tubes; S.straight = o.straight || []; if (o.ws && o.ws !== S.ws) { S.ws = o.ws; applyWorkspace(); } S.active = Math.min(o.active, list().length - 1);
  if (!item(S.sel)) S.sel = null;
  $('#btnUndo').disabled = hIdx <= 0; $('#btnRedo').disabled = hIdx >= history.length - 1;
  renderAll(true);
}
const undo = () => hIdx > 0 && restore(hIdx - 1), redo = () => hIdx < history.length - 1 && restore(hIdx + 1);

function toast(msg, action) {
  const t = $('#toast'); t.hidden = false; t.innerHTML = `<span>${msg}</span>`;
  if (action) { const b = document.createElement('button'); b.textContent = action.label; b.className = 'btn sm'; b.onclick = () => { action.fn(); t.hidden = true; }; t.appendChild(b); }
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), action ? 12000 : 3200);
}

// --------------------------------------------------------------------------- item ops
function distFromL(it, L) { return Math.max(0, it.set === 'CTR' ? L : T.total - L); }
function placeItem(type, L, hour, cap) {
  const spec = fallbackSpec(type);
  const set = L < T.total / 2 ? 'CTR' : 'FOOT'; // measured from whichever end is nearer
  const it = { id: nextId++, set, dist: 0, hour, type, dir: '00:00', mirror: isStraight() || L < 1 ? 'No' : 'Yes' };
  it.dist = Math.round(distFromL(it, L) * 10) / 10;
  if (cap && isStraight()) { it.face = cap.face; it.set = cap.face === 'capL' ? 'CTR' : 'FOOT'; it.dist = Math.round(cap.rad * 10) / 10; it.hour = hour; it.mirror = 'No'; }
  tube().items.push(it); S.sel = it.id; commit(); renderAll(false);
}
function moveItem(id, L, hour, live, cap) {
  const it = item(id); if (!it) return;
  if (cap && isStraight()) { it.face = cap.face; it.set = cap.face === 'capL' ? 'CTR' : 'FOOT'; it.dist = Math.round(cap.rad * 10) / 10; it.hour = hour; live ? refreshItems() : renderAll(false); return; }
  if (it.face) { delete it.face; it.set = L < T.total / 2 ? 'CTR' : 'FOOT'; }
  it.dist = Math.round(distFromL(it, L) * 10) / 10; it.hour = hour;
  live ? refreshItems() : renderAll(false);
}
function deleteItem(id) { const t = tube(); t.items = t.items.filter((i) => i.id !== id); if (S.sel === id) S.sel = null; commit(); renderAll(false); }
function duplicateItem(id) {
  const it = item(id); if (!it) return;
  const c = { ...it, id: nextId++, dist: it.dist + 0 };
  tube().items.push(c); S.sel = c.id; commit(); renderAll(false);
}
let dragging = null;

// ---- seams (panel cuts), addressed by ruler distance from the crown
function arcAtL(L) {
  const cum = T.cum, E = [0]; let e = 0; tube().cuts.forEach((f) => { e += f; E.push(e); });
  const n = cum.length - 1; // last vertex = ground end
  for (let k = 1; k <= n; k++) {
    if (L <= cum[k] || k === n) {
      const e0 = E[k - 1], e1 = k < n ? E[k] : T.halfArc, c0 = cum[k - 1], c1 = cum[k];
      return e0 + (L - c0) / Math.max(1e-6, c1 - c0) * (e1 - e0);
    }
  }
  return 0;
}
const cutsFromE = (E) => E.map((e, i) => Math.round((e - (E[i - 1] || 0)) * 10) / 10);
function cumE() { const E = []; let e = 0; tube().cuts.forEach((f) => { e += f; E.push(e); }); return E; }
function addSeamAt(L, keepTool) {
  const E = cumE(), ne = Math.round(arcAtL(L) * 10) / 10;
  if (ne < 10 || ne > T.halfArc - 40) return toast('Too close to the crown or the ground cut for a seam.');
  if (E.some((x) => Math.abs(x - ne) < 10)) return toast('There is already a seam here.');
  E.push(ne); E.sort((a, b) => a - b); tube().cuts = cutsFromE(E); commit(); renderAll(false); toast(`Seam added at ${fmt(L)} mm`);
}
function removeSeam(k) {
  const E = cumE(); E.splice(k - 1, 1); tube().cuts = cutsFromE(E); commit(); renderAll(false); toast(`Seam ${k} removed — panels merged`);
}
function showMenu(x, y, entries) {
  let m = document.getElementById('ctxMenu');
  if (!m) { m = document.createElement('div'); m.id = 'ctxMenu'; document.body.appendChild(m); }
  m.innerHTML = '';
  for (const en of entries) {
    if (en === '-') { m.appendChild(document.createElement('hr')); continue; }
    if (en.head) { const h = document.createElement('div'); h.className = 'ch'; h.textContent = en.head; m.appendChild(h); continue; }
    const b = document.createElement('button'); b.textContent = en.label; if (en.danger) b.className = 'danger';
    b.onclick = () => { m.hidden = true; en.fn(); }; m.appendChild(b);
  }
  m.hidden = false; m.style.left = Math.max(4, Math.min(x, innerWidth - 230)) + 'px'; m.style.top = Math.max(4, Math.min(y, innerHeight - m.offsetHeight - 8)) + 'px';
}
document.addEventListener('pointerdown', (e) => { const m = document.getElementById('ctxMenu'); if (m && !m.contains(e.target)) m.hidden = true; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { const m = document.getElementById('ctxMenu'); if (m) m.hidden = true; } });
function onContext(h, x, y, L) {
  const e = [];
  if (h && h.kind === 'item') {
    const it = item(h.id); if (!it) return; select(it.id);
    e.push({ head: `${it.type} · ${it.face ? (it.face === 'capL' ? 'left cap' : 'right cap') : it.set === 'CTR' ? 'crown' : 'foot'} · h${it.hour}` });
    e.push({ label: it.mirror === 'No' ? '⇋  Mirror to both sides: OFF → turn on' : '⇋  Mirror to both sides: ON → turn off', fn: () => { it.mirror = it.mirror === 'No' ? 'Yes' : 'No'; commit(); renderAll(false); } });
    e.push({ label: 'Duplicate', fn: () => duplicateItem(it.id) });
    for (const m of ['Opposite']) if (m !== it.mirror) e.push({ label: `Mirror: ${m}`, fn: () => { it.mirror = m; commit(); renderAll(false); } });
    e.push({ label: 'Spin +30° (1 h)', fn: () => { it.dir = degToTime((timeToDeg(it.dir) + 30) % 360); commit(); renderAll(false); } });
    e.push('-'); e.push({ label: 'Delete', danger: true, fn: () => deleteItem(it.id) });
  } else if (h && h.kind === 'cut') {
    e.push({ head: `Seam ${h.k}` }); e.push({ label: 'Remove seam (merge panels)', danger: true, fn: () => removeSeam(h.k) });
  } else if (L != null) {
    e.push({ head: h && h.cap ? `${h.cap.face === 'capL' ? 'Left' : 'Right'} cap · r ${fmt(h.cap.rad)} mm` : isStraight() ? `${fmt(L)} mm from the left end` : `${fmt(L)} mm from crown` });
    if (!isStraight()) e.push({ label: 'Add seam / panel here', fn: () => addSeamAt(L) });
    if (h && h.kind === 'lane') {
      if (!isStraight()) e.push('-'); e.push({ head: 'Place hardware here' });
      for (const t of [...new Set([...S.ctrNames, ...S.footNames])]) e.push({ label: t, fn: () => placeItem(t, h.L, h.hour, h.cap) });
    }
  } else return;
  showMenu(x, y, e);
}

function select(id) { S.sel = id; refreshItems(); renderInspector(); renderHwList(); }
function setTool(type) {
  S.tool = type === S.tool ? null : type; if (S.tool) { S.seam = false; unroll.seamTool = false; S.lastTool = S.tool; }
  view.setTool(S.tool); unroll.tool = S.tool; unroll.draw(); syncTools(); renderPalette();
}
function setSeamTool(on) {
  S.seam = on; unroll.seamTool = on; if (on && S.tool) { S.tool = null; view.setTool(null); unroll.tool = null; renderPalette(); }
  unroll.draw(); syncTools();
}
function syncTools() {
  const b = $('#banner'); b.hidden = !(S.tool || S.seam);
  if (S.tool) b.textContent = `Placing ${S.tool} — click the tube or the timeline · Esc to stop`;
  else if (S.seam) b.textContent = 'Adding seams — click the timeline where a seam should go · Esc to stop';
  $('#toolSelect').classList.toggle('on', !S.tool && !S.seam); $('#toolPlace').classList.toggle('on', !!S.tool); $('#toolSeam').classList.toggle('on', S.seam);
}
function setTheme(light) {
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  try { localStorage.setItem('tubeDesigner.theme', light ? 'light' : 'dark'); } catch {}
  $('#btnTheme').innerHTML = icon(light ? 'moon' : 'sun');
  if (view) view.setTheme(light); if (unroll) unroll.draw();
}
const toggleBtn = (id, key, label) => { const b = $(id); b.onclick = () => { const on = !b.classList.contains('on'); b.classList.toggle('on', on); label(on); }; return b; };

// --------------------------------------------------------------------------- rendering
function renderAll(fitView) {
  const t = tube(); T = buildTube(t);
  renderTabs(); renderTubeFields(); renderCuts(); renderReadout();
  view.setTube(T, fitView && !renderAll.once); if (fitView) renderAll.once = true;
  if (fitView) unroll.userView = false;
  refreshItems(); renderHwList(); renderInspector(); renderBom(); renderPalette();
}
function refreshItems() {
  const t = tube();
  view.setItems(t.items, S.sel);
  unroll.set(T, t.items, S.sel, S.tool);
}
function duplicateTube(i) {
  const L_ = list(), src = L_[i], copy = JSON.parse(JSON.stringify(src));
  const taken = new Set([...S.tubes, ...S.straight].map((t) => t.sheet));
  let base = src.sheet.replace(/ copy( \d+)?$/, ''), name = base + ' copy', k = 2;
  while (taken.has(name)) name = `${base} copy ${k++}`;
  copy.sheet = name.slice(0, 31);
  L_.splice(i + 1, 0, copy); S.active = i + 1; S.sel = null; commit(); renderAll(true); toast(`Duplicated as "${copy.sheet}"`);
}
function deleteTube(i) {
  const L_ = list();
  if (L_.length < 2) { toast('A workspace needs at least one tube'); return; }
  const name = L_[i].sheet;
  if (!confirm(`Delete tube "${name}" from this session? (Undo brings it back)`)) return;
  L_.splice(i, 1); S.active = Math.min(S.active > i ? S.active - 1 : S.active, L_.length - 1); S.sel = null; commit(); renderAll(true); toast(`Deleted "${name}"`);
}
function applyWorkspace() {
  const st = isStraight();
  document.body.dataset.ws = S.ws;
  $('#wsBtns').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.ws === S.ws));
  const f = $('#hwFilter').querySelectorAll('button'); f[1].textContent = st ? 'From left' : 'From crown'; f[2].textContent = st ? 'From right' : 'From foot';
  $('#srcInfo').textContent = st ? 'straight tubes (new sheet)' : (S.source ? S.source.split(/[\\/]/).pop() : '');
  if (S.seam) setSeamTool(false);
  $('#unrollTitle').textContent = st ? 'Tube length' : 'Unrolled tube';
  $('#unrollHint').textContent = st ? 'x = distance from the left end · y = clock hour (0 top, 3 front +Z, 6 underside, 9 back −Z) · the two dials on the right are the end caps' : 'x = distance from crown along the ruler · y = clock hour (0 top, 3 front +Z, 6 inner, 9 back −Z)';
}
function setWorkspace(ws) {
  if (ws === S.ws) return;
  S.ws = ws; if (isStraight() && !S.straight.length) S.straight.push(emptyStraight('STRAIGHT-1'));
  S.active = 0; S.sel = null; if (S.tool) setTool(S.tool);
  applyWorkspace(); commit(); renderAll(true);
}
function renderTabs() {
  const n = $('#tabs'); n.innerHTML = '';
  list().forEach((t, i) => {
    const b = document.createElement('button'); b.textContent = t.sheet; b.className = i === S.active ? 'on' : '';
    b.onclick = () => { S.active = i; S.sel = null; renderAll(true); };
    b.title = 'Right-click to duplicate or delete';
    b.oncontextmenu = (ev) => {
      ev.preventDefault();
      const e = [{ head: t.sheet }, { label: 'Duplicate as new page', fn: () => duplicateTube(i) }];
      e.push('-'); e.push({ label: 'Delete', danger: true, fn: () => deleteTube(i) });
      showMenu(ev.clientX, ev.clientY, e);
    };
    n.appendChild(b);
  });
}
const dimKeys = () => (isStraight() ? [['L', 'length'], ['D', 'tube']] : [['W', 'width'], ['H', 'height'], ['D', 'tube']]);
function renderTubeFields() {
  const t = tube();
  $('#fName').value = t.sheet; dimKeys().forEach(([k, key]) => { $('#f' + k).value = t[key]; const r = $('#s' + k); r.min = Math.min(+r.min, t[key]); r.max = Math.max(+r.max, t[key]); r.value = t[key]; });
  $('#sheetName').textContent = ''; $('#srcInfo').textContent = S.source ? S.source.split(/[\\/]/).pop() : '';
}
function renderReadout() {
  if (T.straight) {
    $('#readout').innerHTML = [['Length', fmt(T.total, 0) + ' mm'], ['Diameter', fmt(T.D, 0) + ' mm'], ['Circumference', fmt(Math.PI * T.D, 1) + ' mm'], ['Mirror plane at', fmt(T.mirrorX, 1) + ' mm']].map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
    return;
  }
  const rows = [
    ['Catenary a', fmt(T.a, 2) + ' mm'], ['Curve arc length', fmt(T.arcTotal, 1) + ' mm'], ['Half arc (crown→ground)', fmt(T.halfArc, 1) + ' mm'],
    ['Ruler length (crown→ground cut)', fmt(T.total, 1) + ' mm'], ['Panels', String(T.cuts.length + 1) + ' per leg'],
  ];
  const ign = T.status.filter((s) => s !== 'OK').length;
  if (ign) rows.push(['Ignored cuts', ign + ' (beyond the tube)']);
  $('#readout').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd class="${k === 'Ignored cuts' ? 'warn' : ''}">${v}</dd>`).join('');
}
function renderCuts() {
  const t = tube(), el = $('#cuts'); if (isStraight()) return;
  el.innerHTML = '<span></span><span class="hdr">panel length</span><span class="hdr" style="text-align:right">seam at</span><span></span>';
  let e = 0;
  t.cuts.forEach((f, i) => {
    e += f;
    const n = document.createElement('span'); n.className = 'n'; n.textContent = i + 1;
    const inp = document.createElement('input'); inp.type = 'number'; inp.step = '0.1'; inp.value = f; inp.min = 1;
    inp.oninput = () => { const v = parseFloat(inp.value); if (v > 0) { t.cuts[i] = v; renderAfterGeom(); } };
    inp.onchange = () => { commit(); };
    const ee = document.createElement('span'); ee.className = 'e'; ee.textContent = fmt(e, 1);
    const d = document.createElement('span'); d.className = 'dot' + (T.status[i] === 'OK' ? '' : ' bad'); d.title = T.status[i];
    el.append(n, inp, ee, d);
  });
}
function renderAfterGeom() { T = buildTube(tube()); view.setTube(T); renderReadout(); refreshItems(); renderHwList(); updateCutEs(); }
function updateCutEs() { if (isStraight()) return; let e = 0; const cells = $('#cuts').querySelectorAll('.e'); const dots = $('#cuts').querySelectorAll('.dot'); tube().cuts.forEach((f, i) => { e += f; if (cells[i]) cells[i].textContent = fmt(e, 1); if (dots[i]) dots[i].className = 'dot' + (T.status[i] === 'OK' ? '' : ' bad'); }); }

function renderHwList() {
  const t = tube(), el = $('#hwList'); el.innerHTML = '';
  const list = t.items.filter((i) => S.filter === 'all' || i.set === S.filter).slice().sort((a, b) => (a.set === b.set ? a.dist - b.dist : a.set === 'CTR' ? -1 : 1));
  $('#hwCount').textContent = `${t.items.length} placed`;
  for (const it of list) {
    const spec = fallbackSpec(it.type);
    const d = document.createElement('div'); d.className = 'hw' + (it.id === S.sel ? ' on' : '');
    d.innerHTML = `<i class="sw" style="background:${hex(spec.color)}"></i><span class="t"><span class="tag ${it.set === 'FOOT' ? 'foot' : ''}">${it.face ? (it.face === 'capL' ? 'CAP L' : 'CAP R') : isStraight() ? (it.set === 'CTR' ? 'L' : 'R') : (it.set === 'CTR' ? 'CRN' : 'FOOT')}</span>${it.type}</span><span class="m">${it.face ? 'r ' : ''}${fmt(it.dist)} · h${it.hour}${it.mirror === 'Yes' ? ' ⇋' : it.mirror === 'Opposite' ? ' ↔' : ''}</span><span class="x" title="Delete">✕</span>`;
    d.onclick = (e) => { if (e.target.classList.contains('x')) return deleteItem(it.id); select(it.id); view.focusItem(it); };
    el.appendChild(d);
  }
  if (!list.length) el.innerHTML = '<div class="ins-empty">Nothing here yet — pick a part from the palette and click on the tube.</div>';
}
function renderPalette() {
  const el = $('#palette'); el.innerHTML = '';
  const q = S.q.trim().toLowerCase();
  const names = [...new Set([...S.ctrNames, ...S.footNames])].filter((n) => !q || n.toLowerCase().includes(q) || fallbackSpec(n).label.toLowerCase().includes(q));
  if (!names.length) el.innerHTML = '<div class="palette-empty">No parts match.</div>';
  for (const type of names) {
    const spec = fallbackSpec(type);
    const c = document.createElement('div'); c.className = 'card-hw' + (S.tool === type ? ' on' : '');
    const sets = '';
    c.title = `${spec.label}\nDrag onto the tube or the timeline, or click and then click the tube`;
    c.innerHTML = `<div class="thumb"><img alt="" draggable="false" src="${thumbs[type] || ''}"></div><div class="sets">${sets}</div>${spec.approx ? '<span class="ap" title="Preview shape approximated — the sheet value is exact">approx</span>' : ''}<b>${type}</b>`;
    c.onclick = () => setTool(type);
    c.draggable = true;
    c.ondragstart = (e) => { dragging = type; e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', type); const im = c.querySelector('img'); if (im && e.dataTransfer.setDragImage) e.dataTransfer.setDragImage(im, 24, 24); c.classList.add('dragging'); };
    c.ondragend = () => { dragging = null; c.classList.remove('dragging'); view.clearGhost(); unroll.dragType = null; unroll.draw(); };
    el.appendChild(c);
  }
}
function renderBom() {
  const b = bom(tube().items), el = $('#bom'); el.innerHTML = '';
  let tot = 0;
  Object.entries(b).sort((a, c) => c[1] - a[1]).forEach(([type, n]) => { tot += n; const s = fallbackSpec(type); el.insertAdjacentHTML('beforeend', `<div><i class="sw" style="background:${hex(s.color)}"></i><span>${type}</span><b>${n}</b></div>`); });
  $('#bomTotal').textContent = isStraight() ? `${tot} pieces` : `${tot} pieces (both legs)`;
  if (!tot) el.innerHTML = '<div class="ins-empty" style="grid-column:1/-1">No hardware yet.</div>';
}

// --------------------------------------------------------------------------- inspector
function dialSvg(kind, value, onChange) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg'); svg.setAttribute('viewBox', '-60 -60 120 120');
  const R = 46;
  let h = `<circle class="d-bg" r="${R}"/><circle class="d-ring" r="${R - 12}"/>`;
  if (kind === 'hour') {
    for (let i = 0; i < 12; i++) { const a = (i * 30 - 90) * Math.PI / 180, x = Math.cos(a) * (R - 6), y = Math.sin(a) * (R - 6); const on = i === value;
      h += `<g data-h="${i}" style="cursor:pointer"><circle class="d-dot ${on ? 'on' : ''}" cx="${x}" cy="${y}" r="${on ? 7.5 : 6}"/><text class="d-num ${on ? 'on' : ''}" x="${x}" y="${y + 3.2}" font-size="8.5" text-anchor="middle">${i}</text></g>`; }
    h += `<circle class="d-ctr" r="9"/><text class="d-lbl" y="3" font-size="8" text-anchor="middle">tube</text>`;
    h += `<text class="d-lbl" y="-23" font-size="6.6" text-anchor="middle">outer</text><text class="d-lbl" y="29" font-size="6.6" text-anchor="middle">inner</text>`;
  } else {
    for (let i = 0; i < 24; i++) { const a = (i * 15 - 90) * Math.PI / 180; h += `<line class="d-tick ${i % 6 === 0 ? 'maj' : ''}" x1="${Math.cos(a) * (R - 4)}" y1="${Math.sin(a) * (R - 4)}" x2="${Math.cos(a) * R}" y2="${Math.sin(a) * R}"/>`; }
    const a = (value - 90) * Math.PI / 180;
    h += `<rect class="d-body" x="-17" y="-9" width="34" height="18" rx="3" transform="rotate(${value})"/><line class="d-needle" x1="0" y1="0" x2="${Math.cos(a) * (R - 8)}" y2="${Math.sin(a) * (R - 8)}" stroke-width="2.4" stroke-linecap="round"/><circle class="d-pin" r="3"/>`;
    h += `<text class="d-lbl" y="-28" font-size="6.6" text-anchor="middle">up the tube</text>`;
  }
  svg.innerHTML = h;
  if (kind === 'hour') svg.addEventListener('click', (e) => { const g = e.target.closest('[data-h]'); if (g) onChange(parseInt(g.dataset.h, 10)); });
  else {
    const setFrom = (e, snap) => { const b = svg.getBoundingClientRect(); const x = e.clientX - (b.left + b.width / 2), y = e.clientY - (b.top + b.height / 2); let d = Math.atan2(y, x) * 180 / Math.PI + 90; d = ((d % 360) + 360) % 360; const st = e.shiftKey ? 0.5 : 15; onChange(Math.round(d / st) * st % 360, snap); };
    let dn = false; svg.addEventListener('pointerdown', (e) => { dn = true; svg.setPointerCapture(e.pointerId); setFrom(e, false); });
    svg.addEventListener('pointermove', (e) => dn && setFrom(e, false)); svg.addEventListener('pointerup', (e) => { dn = false; setFrom(e, true); });
  }
  return svg;
}
function renderInspector() {
  const el = $('#inspector'); const it = item(S.sel);
  if (!it) { el.innerHTML = '<header><h2>Inspector</h2></header><div class="ins-empty">Nothing selected. Click a part in the 3D view, the timeline or the list to edit its exact position, clock hour, spin and mirroring.</div>'; return; }
  const spec = fallbackSpec(it.type), names = allNames();
  const L = itemL(T, it);
  el.innerHTML = `<header><h3><span class="swatch" style="background:${hex(spec.color)}"></span>${it.type}<small>${spec.label}</small></h3></header>
    <label class="field-l">Part</label><select id="iType">${(names.includes(it.type) ? names : [it.type, ...names]).map((n) => `<option ${n === it.type ? 'selected' : ''}>${n}</option>`).join('')}</select>
    ${isStraight() ? `<label class="field-l">Surface</label><div class="seg full" id="iFace"><button data-f="" class="${it.face ? '' : 'on'}">Tube</button><button data-f="capL" class="${it.face === 'capL' ? 'on' : ''}">Left cap</button><button data-f="capR" class="${it.face === 'capR' ? 'on' : ''}">Right cap</button></div>` : ''}
    ${it.face ? '' : '<label class="field-l">Measured from</label>'}
    <div class="seg full" id="iSet" style="${it.face ? 'display:none' : ''}"><button data-s="CTR" class="${it.set === 'CTR' ? 'on' : ''}">${isStraight() ? 'Left end' : 'Crown'}</button><button data-s="FOOT" class="${it.set === 'FOOT' ? 'on' : ''}">${isStraight() ? 'Right end' : 'Foot'}</button></div>
    <label class="field-l">${it.face ? `Radius from the cap centre <em>0 – ${fmt(T.r)} mm</em>` : `Distance along ruler <em>${isStraight() ? `${fmt(L)} from left end · ${fmt(T.total - L)} from right end` : `${fmt(L)} from crown · ${fmt(T.total - L)} from foot`}</em>`}</label>
    <div class="pos-row"><input id="iRange" type="range" min="0" max="${it.face ? Math.round(T.r) : Math.round(T.total)}" step="0.5" value="${it.dist}"><input id="iDist" type="number" step="0.5" value="${it.dist}"></div>
    <div class="dials"><div class="dial"><span class="cap">Position · clock hour</span><div id="dHour"></div><span class="val">${it.hour}</span></div>
      <div class="dial"><span class="cap">Direction · spin</span><div id="dSpin"></div><span class="val" id="vSpin">${it.dir}</span></div></div>
    ${it.face ? `<div class="pos-row" style="margin-top:8px"><span class="field-l" style="margin:0">Hour on cap (0–12)</span><input id="iHour" type="number" step="0.25" min="0" max="12" value="${it.hour}"></div>` : ''}
    <div class="pos-row" style="margin-top:8px"><span class="field-l" style="margin:0">Spin (HH:MM)</span><input id="iDir" type="text" value="${it.dir}" spellcheck="false"></div>
    <label class="field-l">Mirror</label>
    <div class="seg full" id="iMir"><button data-m="No" class="${it.mirror === 'No' ? 'on' : ''}" title="${isStraight() ? 'Only where it is placed' : 'Reference leg only (left, viewed from the front)'}">${isStraight() ? 'Here only' : 'One leg'}</button><button data-m="Yes" class="${it.mirror === 'Yes' ? 'on' : ''}" title="${isStraight() ? 'Also at the mirrored position (reflected across mid-length)' : 'Placed on both legs'}">${isStraight() ? 'Both ends' : 'Both legs'}</button><button data-m="Opposite" class="${it.mirror === 'Opposite' ? 'on' : ''}" title="${isStraight() ? 'Only at the mirrored position' : 'Far leg only'}">${isStraight() ? 'Mirrored only' : 'Far leg'}</button></div>
    <div class="btnrow"><button id="iDup" class="btn sm">${icon('copy', 13)}Duplicate</button><button id="iFocus" class="btn sm">${icon('crosshair', 13)}Focus</button><button id="iDel" class="btn sm danger">${icon('trash-2', 13)}Delete</button></div>`;
  $('#dHour').appendChild(dialSvg('hour', it.hour, (h) => { it.hour = h; commit(); renderAll(false); }));
  $('#dSpin').appendChild(dialSvg('spin', timeToDeg(it.dir), (deg, fin) => { it.dir = degToTime(deg); if (fin) { commit(); renderAll(false); } else { refreshItems(); const v = $('#vSpin'); if (v) v.textContent = it.dir; $('#iDir').value = it.dir; } }));
  const setDist = (v, fin) => { if (!Number.isFinite(v)) return; it.dist = Math.max(0, it.face ? Math.min(v, T.r) : v); refreshItems(); renderHwList(); if (fin) { commit(); renderAll(false); } };
  $('#iRange').oninput = (e) => { $('#iDist').value = e.target.value; setDist(parseFloat(e.target.value), false); }; $('#iRange').onchange = (e) => setDist(parseFloat(e.target.value), true);
  $('#iDist').onchange = (e) => setDist(parseFloat(e.target.value), true);
  $('#iType').onchange = (e) => { it.type = e.target.value; commit(); renderAll(false); };
  if ($('#iFace')) $('#iFace').onclick = (e) => { const f = e.target.dataset.f; if (f === undefined || f === (it.face || '')) return; if (f) { it.face = f; it.set = f === 'capL' ? 'CTR' : 'FOOT'; it.dist = Math.round(T.r * 5) / 10; } else { delete it.face; it.dist = 200; it.set = 'CTR'; } commit(); renderAll(false); };
  if ($('#iHour')) $('#iHour').onchange = (e) => { const v = parseFloat(e.target.value); if (Number.isFinite(v)) { it.hour = ((Math.round(v * 4) / 4) % 12 + 12) % 12; commit(); renderAll(false); } };
  if ($('#iSet')) $('#iSet').onclick = (e) => { const s = e.target.dataset.s; if (!s || s === it.set) return; const keep = itemL(T, it); it.set = s; it.dist = Math.round(distFromL(it, keep) * 10) / 10; commit(); renderAll(false); };
  $('#iMir').onclick = (e) => { const m = e.target.dataset.m; if (!m) return; it.mirror = m; commit(); renderAll(false); };
  $('#iDir').onchange = (e) => { const m = e.target.value.match(/^(\d{1,2}):(\d{2})$/); if (m) { it.dir = degToTime(timeToDeg(e.target.value)); commit(); renderAll(false); } else e.target.value = it.dir; };
  $('#iDup').onclick = () => duplicateItem(it.id); $('#iDel').onclick = () => deleteItem(it.id); $('#iFocus').onclick = () => view.focusItem(it);
}

// --------------------------------------------------------------------------- cuts dragging in the unrolled view
let cutBase = null;
function cutDrag(k, newE, fin) {
  const t = tube();
  if (!cutBase) cutBase = { cuts: [...t.cuts], E: [...t.cuts].reduce((a, f) => (a.push((a[a.length - 1] || 0) + f), a), []) };
  if (fin) { cutBase = null; commit(); renderAll(false); return; }
  const i = k - 1, E = cutBase.E;
  const lo = (E[i - 1] ?? 0) + 5, hi = i + 1 < E.length ? E[i + 1] - 5 : T.halfArc - 40;
  const e = Math.max(lo, Math.min(hi, newE));
  t.cuts = [...cutBase.cuts];
  t.cuts[i] = e - (E[i - 1] ?? 0);
  if (i + 1 < t.cuts.length) t.cuts[i + 1] = E[i + 1] - e;
  T = buildTube(t); view.setTube(T); renderReadout(); renderCuts(); refreshItems();
}

// --------------------------------------------------------------------------- export
function cleanTube(t) {
  if (t.kind === 'straight') return { kind: 'straight', sheet: t.sheet, name: t.name || t.sheet, length: t.length, tube: t.tube, items: t.items.map(({ id, ...r }) => r) };
  return { sheet: t.sheet, name: t.name || t.sheet, width: t.width, height: t.height, tube: t.tube, cuts: t.cuts, items: t.items.map(({ id, ...r }) => r) };
}
function problems(t) {
  const Tt = buildTube(t), out = [];
  if (Tt.status.some((s) => s !== 'OK')) out.push(`Cuts ${Tt.status.map((s, i) => (s !== 'OK' ? i + 1 : null)).filter(Boolean).join(', ')} lie beyond the tube end — Grasshopper ignores them.`);
  for (const it of t.items) {
        if (it.face && it.dist > Tt.r + 0.01) out.push(`${it.type} on a cap lies beyond the cap edge (radius ${it.dist} > ${Tt.r}).`);
        const L = itemL(Tt, it); if (L < -0.01 || L > Tt.total + 0.01) out.push(`${it.type} (${it.set} ${it.dist}) lies outside the tube.`);
  }
  return [...new Set(out)];
}
function openExport() {
  const m = $('#modal'), b = $('#mBody'); m.hidden = false;
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const st = isStraight(); b.innerHTML = `<div class="mrow col"><span class="field-l" style="margin:0">${st ? 'Straight tubes' : 'Tubes'} to write (one sheet each)</span>${list().map((t, i) => `<label class="chk"><input type="checkbox" data-i="${i}" checked><b>${t.sheet}</b><span class="m">${st ? `${t.length} long · Ø${t.tube}` : `${t.width} × ${t.height} · ${t.cuts.length} cuts`} · ${t.items.length} parts</span></label>`).join('')}</div>
    <div id="mWarn"></div>
    <div class="mrow col"><span class="field-l" style="margin:0">File name</span><input id="xName" type="text" value="${st ? 'FMPT_straight_tubes' : 'FMPT01_model_data_designer'}_${stamp}"></div>
    <div class="mrow" style="justify-content:flex-end"><button id="xCancel" class="btn ghost">Cancel</button><button id="xGo" class="btn primary">Write sheet</button></div><div id="xRes"></div>`;
  const upd = () => { const sel = [...b.querySelectorAll('input[data-i]')].filter((c) => c.checked).map((c) => list()[+c.dataset.i]); const p = sel.flatMap((t) => problems(t).map((x) => `<b>${t.sheet}</b>: ${x}`)); $('#mWarn').innerHTML = p.length ? `<div class="warn-list">${p.join('<br>')}</div>` : ''; $('#xGo').disabled = !sel.length; return sel; };
  b.querySelectorAll('input[data-i]').forEach((c) => (c.onchange = upd)); upd();
  $('#xCancel').onclick = () => (m.hidden = true);
  $('#xGo').onclick = async () => {
    const sel = upd(); $('#xGo').disabled = true; $('#xGo').textContent = 'Writing… (Excel recalculates)';
    try {
      if (S.static) {
        if (!st) throw new Error('Arch export fills your Excel template and needs the local app (python server.py). Switch to Straight tubes to export from the browser.');
        const nm = await downloadStraight(sel.map(cleanTube), $('#xName').value);
        $('#xRes').innerHTML = `<div class="ok-box"><b>Sheet downloaded.</b><div class="path">${nm}</div><div style="margin-top:8px;color:#8fd9cc">Open <i>FMPT straight tubes.gh</i>, point its <i>EXCEL FILE</i> panel to this file and pick the sheet with the slider.</div></div>`;
        $('#xGo').textContent = 'Write sheet'; $('#xGo').disabled = false; return;
      }
      const r = await fetch(st ? '/api/export_straight' : '/api/export', { method: 'POST', body: JSON.stringify({ tubes: sel.map(cleanTube), fileName: $('#xName').value, ctrNames: allNames(), footNames: allNames() }) });
      const j = await r.json(); if (j.error) throw new Error(j.error);
      $('#xRes').innerHTML = `<div class="ok-box"><b>Sheet written.</b> ${j.cached ? 'All formulas are calculated, so Grasshopper can read it straight away.' : `<br><span style="color:#ffd699">${j.note}</span>`}<div class="path" id="xPath">${j.path}</div>
        <div class="mrow" style="margin:0"><button id="xDl" class="btn sm">Download</button><button id="xRev" class="btn sm">Show in folder</button><button id="xCopy" class="btn sm">Copy path</button></div>
        <div style="margin-top:8px;color:#8fd9cc">${st ? 'Open <i>FMPT straight tubes.gh</i>, point its <i>FILE</i> panel to this file and pick the sheet' : 'In Grasshopper, point the <i>EXCEL FILE</i> path panel to this file and set the sheet name to one of'}: ${sel.map((t) => `<b>${t.sheet}</b>`).join(', ')}.</div></div>`;
      $('#xDl').onclick = () => (location.href = '/api/download?file=' + encodeURIComponent(j.file));
      $('#xRev').onclick = () => fetch('/api/reveal?file=' + encodeURIComponent(j.file));
      $('#xCopy').onclick = () => { navigator.clipboard.writeText(j.path); toast('Path copied'); };
    } catch (e) { $('#xRes').innerHTML = `<div class="warn-list"><b>Export failed:</b> ${e.message}</div>`; }
    $('#xGo').textContent = 'Write sheet'; $('#xGo').disabled = false;
  };
}

// --------------------------------------------------------------------------- boot
async function loadWorkbook(url, opts) {
  const r = await fetch(url, opts); const j = await r.json(); if (j.error) throw new Error(j.error); return j;
}
function wire() {
  const num = (id, key) => { $(id).oninput = (e) => { const v = parseFloat(e.target.value); if (v > 0) { tube()[key] = v; renderAfterGeom(); } }; $(id).onchange = () => { commit(); renderAll(false); }; };
  num('#fW', 'width'); num('#fH', 'height'); num('#fD', 'tube'); num('#fL', 'length');
  [['W', 'width'], ['H', 'height'], ['D', 'tube'], ['L', 'length']].forEach(([k, key]) => {
    const r = $('#s' + k);
    r.oninput = () => { tube()[key] = +r.value; $('#f' + k).value = r.value; renderAfterGeom(); };
    r.onchange = () => { commit(); renderAll(false); };
  });
  $('#fName').onchange = (e) => { const t = tube(); t.sheet = e.target.value.replace(/[\\/*?:\[\]]/g, '-').slice(0, 31) || t.sheet; commit(); renderAll(false); };
  $('#cutAdd').onclick = () => { const t = tube(); t.cuts.push(t.cuts[t.cuts.length - 1] || 300); commit(); renderAll(false); };
  $('#cutDel').onclick = () => { const t = tube(); if (t.cuts.length > 1) { t.cuts.pop(); commit(); renderAll(false); } };
  $('#hwFilter').onclick = (e) => { const f = e.target.dataset.f; if (!f) return; S.filter = f; $('#hwFilter').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.f === f)); renderHwList(); };
  $('#viewBtns').onclick = (e) => { const b = e.target.closest('button'); if (!b || !b.dataset.v) return; view.view(b.dataset.v); $('#viewBtns').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); };
  toggleBtn('#tXray', 'xray', (on) => view.setOptions({ xray: on }));
  toggleBtn('#tHours', 'hours', (on) => view.setOptions({ hours: on }));
  toggleBtn('#tGrid', 'grid', (on) => view.setOptions({ grid: on }));
  toggleBtn('#tSnap', 'snap', (on) => { S.snap = on ? 1 : 0.1; toast(on ? 'Snapping to whole millimetres' : 'Free positioning (0.1 mm)'); });
  $('#toolSelect').onclick = () => { if (S.tool) setTool(S.tool); setSeamTool(false); syncTools(); };
  $('#toolPlace').onclick = () => { if (S.tool) return setTool(S.tool); const t = S.lastTool || S.ctrNames[0]; if (t) setTool(t); };
  $('#toolSeam').onclick = () => setSeamTool(!S.seam);
  $('#btnTheme').onclick = () => setTheme(document.documentElement.dataset.theme !== 'light');
  $('#btnHelp').onclick = () => { $('#help').hidden = !$('#help').hidden; $('#btnHelp').classList.toggle('on', !$('#help').hidden); };
  $('#helpClose').onclick = () => { $('#help').hidden = true; $('#btnHelp').classList.remove('on'); };
  $('#libQ').oninput = (e) => { S.q = e.target.value; renderPalette(); };
  $('#viewBtns').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === 'iso'));
  $('#btnUndo').onclick = undo; $('#btnRedo').onclick = redo;
  $('#wsBtns').onclick = (e) => { const b = e.target.closest('button'); if (b && b.dataset.ws) setWorkspace(b.dataset.ws); };
  $('#btnExport').onclick = openExport; $('#mClose').onclick = () => ($('#modal').hidden = true);
  $('#modal').onclick = (e) => { if (e.target.id === 'modal') $('#modal').hidden = true; };
  $('#addTube').onclick = () => { const L_ = list(); const n = isStraight() ? emptyStraight('STRAIGHT-' + (L_.length + 1)) : emptyTube('NEW-TUBE-' + (L_.length + 1)); n.items = []; L_.push(n); S.active = L_.length - 1; S.sel = null; commit(); renderAll(true); };
  $('#btnOpen').onclick = () => $('#fileIn').click();
  $('#fileIn').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const buf = await f.arrayBuffer(), wbk = await readWorkbook(buf);
      if (wbk.straight.length) { // straight-tube sheets written by this tool
        S.straight = wbk.straight.map((t) => ({ ...t, items: t.items.map((i) => ({ ...i, id: nextId++ })) }));
        S.ws = 'straight'; applyWorkspace(); S.active = 0; S.sel = null; S.tool = null; commit(); renderAll(true); toast(`Opened ${S.straight.length} straight tube sheet(s) from ${f.name}`);
      } else if (S.static) {
        if (!wbk.arch) throw new Error('no arch or straight-tube sheets found in this workbook');
        S.ws = 'arch'; applyWorkspace(); adopt({ ...wbk.arch, source: f.name }); renderAll(true); toast('Opened ' + f.name);
      } else { adopt(await loadWorkbook('/api/upload', { method: 'POST', body: buf, headers: { 'X-File-Name': f.name } })); renderAll(true); toast('Opened ' + f.name); }
    } catch (er) { toast('Could not open: ' + er.message); }
    e.target.value = '';
  };
  $('#btnReload').onclick = async () => { if (history.length > 1 && !confirm('Discard the changes in this session and re-read the workbook?')) return; try { adopt(await loadWorkbook('/api/workbook')); renderAll(true); toast('Workbook re-read'); } catch (er) { toast(er.message); } };
  window.addEventListener('keydown', (e) => {
    if (/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName) && e.key !== 'Escape') return;
    const it = item(S.sel);
    const k = e.key.toLowerCase(), plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    if (plain && k === 'v') { $('#toolSelect').click(); return; }
    if (plain && k === 'p') { $('#toolPlace').click(); return; }
    if (plain && k === 's') { $('#toolSeam').click(); return; }
    if (plain && k === 'x') { $('#tXray').click(); return; }
    if (plain && k === 'h') { $('#tHours').click(); return; }
    if (plain && k === 'g') { $('#tGrid').click(); return; }
    if (plain && k === 'l') { $('#btnTheme').click(); return; }
    if (plain && k === '?') { $('#btnHelp').click(); return; }
    if (e.key === 'Escape') { if (!$('#help').hidden) $('#helpClose').click(); else if (!$('#modal').hidden) $('#modal').hidden = true; else if (S.tool) setTool(S.tool); else if (S.seam) setSeamTool(false); else select(null); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && it) deleteItem(it.id);
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd' && it) { e.preventDefault(); duplicateItem(it.id); }
    else if (it && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
      e.preventDefault();
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') it.dist = Math.max(0, it.dist + (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 10 : 1) * (it.set === 'CTR' ? 1 : -1));
      else it.hour = (it.hour + (e.key === 'ArrowDown' ? 1 : 11)) % 12;
      commit(); renderAll(false);
    }
  });
}

function hydrateIcons() { document.querySelectorAll('[data-ic]').forEach((el) => { el.innerHTML = icon(el.dataset.ic, +el.dataset.s || 15); }); }
const hoverInfo = (h) => { $('#hoverInfo').textContent = h ? (h.cap ? `${h.cap.face === 'capL' ? 'left' : 'right'} cap · radius ${fmt(h.cap.rad)} mm · hour ${h.hour}` : isStraight() ? `${fmt(h.L)} mm from left end · ${fmt(T.total - h.L)} from right end · hour ${h.hour}` : `${fmt(h.L)} mm from crown · ${fmt(T.total - h.L)} from foot · hour ${h.hour}`) : ''; };
async function main() {
  hydrateIcons();
  let savedTheme = null; try { savedTheme = localStorage.getItem('tubeDesigner.theme'); } catch {}
  view = new View3D($('#vp'), {
    snap: () => S.snap,
    onPick: (id) => select(id), onPlace: (type, L, h, cap) => placeItem(type, L, h, cap), onContext, dragType: () => dragging,
    onDragStart: () => {}, onDrag: (id, L, h, cap) => moveItem(id, L, h, true, cap), onDragEnd: () => { commit(); renderAll(false); },
    onHover: hoverInfo,
  });
  unroll = new Unroll($('#unroll'), {
    snap: () => S.snap,
    onPick: (id) => select(id), onPlace: (type, L, h, cap) => placeItem(type, L, h, cap), onContext, dragType: () => dragging, onSeam: (L) => addSeamAt(L),
    onDrag: (id, L, h, cap) => moveItem(id, L, h, true, cap), onDragEnd: () => { commit(); renderAll(false); },
    onCutDrag: cutDrag, onHover: hoverInfo,
  });
  wire();
  setTheme(savedTheme === 'light');
  try {
    await loadBlocks();
    const data = await loadWorkbook('/api/workbook');
    thumbs = renderThumbs([...new Set([...data.ctrNames, ...data.footNames])]);
    adopt(data);
    try { const sv = JSON.parse(localStorage.getItem('tubeDesigner.v1') || 'null'); if (sv && sv.straight && sv.straight.length) { S.straight = sv.straight; S.straight.forEach((t) => t.items.forEach((i) => (i.id = nextId++))); } } catch {}
    renderAll(true);
    const saved = JSON.parse(localStorage.getItem('tubeDesigner.v1') || 'null');
    // offer the previous session if it differs from what's on disk
    if (saved && saved.source === data.source && JSON.stringify(saved.tubes.map(cleanTube)) !== JSON.stringify(S.tubes.map(cleanTube))) {
      toast('Unsaved changes from your last session were found.', { label: 'Restore', fn: () => { S.tubes = saved.tubes; S.active = Math.min(saved.active || 0, S.tubes.length - 1); S.tubes.forEach((t) => t.items.forEach((i) => (i.id = nextId++))); commit(); renderAll(true); } });
    }
  } catch (e) {
    S.static = true;
    $('#banner').hidden = false; $('#banner').textContent = 'Demo mode (no local server): use Open workbook to load an Excel file (arch or straight-tube sheets). Export downloads straight-tube sheets. Run start.bat for the full app.';
    adoptFallback();
  }
}
function adoptFallback() {
  const t = emptyTube('DEMO'); t.items = [];
  adopt({ tubes: [t], ctrNames: Object.keys(CATALOG).filter((k) => CATALOG[k].sets.includes('CTR')), footNames: Object.keys(CATALOG).filter((k) => CATALOG[k].sets.includes('FOOT')), source: '' });
  thumbs = renderThumbs(Object.keys(CATALOG)); renderAll(true);
}
main();
window.__td = { S, setWorkspace, get T() { return T; }, view: () => view, unroll: () => unroll, placeItem, select, openExport, tube };
