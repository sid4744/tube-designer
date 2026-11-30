import { itemL, capLocate } from './model.js';
import { fallbackSpec } from './hardware.js';

const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const tok = (n, a) => 'rgb(' + css('--' + n) + (a == null ? '' : ' / ' + a) + ')';
const isLight = () => document.documentElement.dataset.theme === 'light';
const hex = (n) => '#' + n.toString(16).padStart(6, '0');

// "Unrolled tube": x = distance along the ruler from the crown, y = clock hour.
export class Unroll {
  constructor(canvas, hooks) {
    this.c = canvas; this.ctx = canvas.getContext('2d'); this.hooks = hooks;
    this.T = null; this.items = []; this.sel = null; this.tool = null; this.seamTool = false;
    this.x0 = 0; this.scale = 0.2; this.m = { l: 58, t: 62, b: 26, r: 18 };
    this.hover = null; this.drag = null; this.fitted = false; this.userView = false;
    const ro = new ResizeObserver(() => { this.resize(); });
    ro.observe(canvas.parentElement);
    canvas.addEventListener('pointermove', (e) => this.onMove(e));
    canvas.addEventListener('pointerdown', (e) => this.onDown(e));
    window.addEventListener('pointerup', (e) => this.onUp(e));
    canvas.addEventListener('pointerleave', () => { this.hover = null; this.draw(); });
    canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    canvas.addEventListener('dblclick', () => this.fit());
    canvas.addEventListener('contextmenu', (e) => { e.preventDefault(); if (this.suppressCtx) { this.suppressCtx = false; return; } const [px, py] = this.pos(e); const h = this.hit(px, py); this.hooks.onContext && this.hooks.onContext(h, e.clientX, e.clientY, this.T && px >= this.m.l ? this.snapL(this.mmAt(px)) : null); });
    // drag & drop from the palette
    canvas.addEventListener('dragover', (e) => {
      const type = this.hooks.dragType && this.hooks.dragType(); if (!type || !this.T) return;
      e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
      const [px, py] = this.pos(e), l = this.laneAt(px, py);
      this.dragType = type; this.hover = l ? { ...l, px, py } : null; this.draw();
    });
    canvas.addEventListener('dragleave', () => { this.dragType = null; this.hover = null; this.draw(); });
    canvas.addEventListener('drop', (e) => {
      const type = this.hooks.dragType && this.hooks.dragType(); e.preventDefault();
      const [px, py] = this.pos(e), l = this.laneAt(px, py);
      this.dragType = null; this.hover = null; this.draw();
      if (type && l) this.hooks.onPlace(type, l.L, l.hour, l.cap);
    });
    this.resize();
  }
  resize() {
    const p = this.c.parentElement, dpr = Math.min(devicePixelRatio || 1, 2);
    this.W = p.clientWidth; this.H = p.clientHeight;
    this.c.width = this.W * dpr; this.c.height = this.H * dpr;
    this.c.style.width = this.W + 'px'; this.c.style.height = this.H + 'px';
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (this.T && !this.userView) this.fit(); else this.draw();
  }
  set(T, items, sel, tool) {
    const first = !this.T;
    this.T = T; this.items = items; this.sel = sel; this.tool = tool;
    if (first || !this.userView) this.fit(); else this.draw();
  }
  fit() {
    if (!this.T) return;
    this.layout();
    const w = this.W - this.m.l - this.m.r;
    this.scale = w / Math.max(this.T.total * 1.02, 100); this.x0 = -this.T.total * 0.005; this.userView = false; this.draw();
  }
  // straight tubes: two cap dials (seen from outside) in a gutter on the right
  layout() {
    const T = this.T;
    if (!T || !T.straight) { this.m.r = 18; this.cap = null; return; }
    const avail = this.H - this.m.t - this.m.b, dd = Math.max(70, Math.min(176, (avail - 14) / 2));
    this.m.r = 18 + dd + 36;
    const cx = this.W - 18 - dd / 2 - 4;
    this.cap = { dd, cx, k: dd / 2 / T.r, capL: { cy: this.m.t + dd / 2 }, capR: { cy: this.m.t + dd * 1.5 + 14 } };
  }
  capPos(face, rad, hour) {
    const c = this.cap, d = c[face], th = (hour * 30 * Math.PI) / 180, rho = rad * c.k;
    return { x: c.cx + (face === 'capR' ? -1 : 1) * rho * Math.sin(th), y: d.cy - rho * Math.cos(th) };
  }
  capAt(px, py) {
    const c = this.cap; if (!c || !this.T) return null;
    for (const face of ['capL', 'capR']) {
      const dx = px - c.cx, dy = c[face].cy - py;
      if (Math.hypot(dx, dy) > c.dd / 2 + 2) continue;
      const th = Math.atan2(face === 'capR' ? -dx : dx, dy), deg = ((th * 180 / Math.PI) % 360 + 360) % 360;
      const s = this.hooks.snap ? this.hooks.snap() : 1;
      const rad = Math.max(0, Math.min(this.T.r, Math.round(Math.hypot(dx, dy) / c.k / s) * s));
      return { kind: 'lane', L: 0, hour: (Math.round(deg / 7.5) * 0.25) % 12, cap: { face, rad } };
    }
    return null;
  }
  laneH() { return (this.H - this.m.t - this.m.b) / 12; }
  xPx(mm) { return this.m.l + (mm - this.x0) * this.scale; }
  mmAt(px) { return (px - this.m.l) / this.scale + this.x0; }
  yHour(py) { return Math.max(0, Math.min(11, Math.floor((py - this.m.t) / this.laneH()))); }
  snapL(L) { const s = this.hooks.snap ? this.hooks.snap() : 1; return Math.max(0, Math.min(this.T.total, Math.round(L / s) * s)); }

  chipRect(it) {
    const spec = fallbackSpec(it.type);
    if (it.face && this.cap) { const p = this.capPos(it.face, Math.min(it.dist, this.T.r), it.hour), w = Math.max(16, (spec.foot || 70) * this.cap.k), h = Math.min(18, w); return { x: p.x - w / 2, y: p.y - h / 2, w, h }; }
    const L = Math.max(0, Math.min(this.T.total, itemL(this.T, it)));
    const w = Math.max(16, (spec.foot || 70) * this.scale), h = this.laneH() * 0.74;
    const x = this.xPx(L) - w / 2, y = this.m.t + ((it.hour % 12) + 0.13) * this.laneH();
    return { x, y, w, h };
  }

  draw() {
    const T = this.T, ctx = this.ctx; if (!ctx) return;
    this.layout();
    ctx.clearRect(0, 0, this.W, this.H);
    const m = this.m, lh = this.laneH();
    const light = isLight(), ink = light ? '0,0,0' : '255,255,255', accent = tok('accent'), muted = tok('muted'), faint = tok('faint');
    ctx.fillStyle = tok('panel'); ctx.fillRect(0, 0, this.W, this.H);
    if (!T || T.verts.length < 2) return;
    const right = this.W - m.r, bottom = this.H - m.b;
    // lanes
    for (let h = 0; h < 12; h++) {
      const y = m.t + h * lh;
      ctx.fillStyle = h % 2 ? `rgba(${ink},0.02)` : `rgba(${ink},0.055)`;
      ctx.fillRect(m.l, y, right - m.l, lh);
      ctx.fillStyle = h % 3 === 0 ? tok('text') : muted;
      ctx.font = (h % 3 === 0 ? '600 ' : '400 ') + '11px ui-monospace, Consolas, monospace';
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(String(h), m.l - 24, y + lh / 2);
      if (h % 3 === 0) { ctx.font = '10px "Geist Variable", system-ui'; ctx.fillStyle = faint; ctx.textAlign = 'left'; ctx.fillText(['top', '+Z', 'inner', '−Z'][h / 3], m.l - 20, y + lh / 2); }
    }
    // region outside the tube
    const xe = this.xPx(T.total);
    ctx.fillStyle = light ? 'rgba(0,0,0,0.08)' : 'rgba(0,0,0,0.35)'; ctx.fillRect(Math.max(m.l, xe), m.t, Math.max(0, right - xe), bottom - m.t);
    // x ticks
    ctx.strokeStyle = `rgba(${ink},0.07)`; ctx.fillStyle = muted; ctx.font = '10px ui-monospace, Consolas, monospace'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    const step = [50, 100, 250, 500, 1000, 2000].find((s) => s * this.scale >= 56) || 2000;
    for (let v = Math.ceil(this.x0 / step) * step; this.xPx(v) < right; v += step) {
      const x = this.xPx(v); if (x < m.l) continue;
      ctx.beginPath(); ctx.moveTo(x, m.t); ctx.lineTo(x, bottom); ctx.stroke();
      ctx.fillText(v, x, bottom + 5);
    }
    // crown + ground cut
    ctx.lineWidth = 2; ctx.strokeStyle = tok('ok'); const xc = this.xPx(0);
    if (xc >= m.l) { ctx.beginPath(); ctx.moveTo(xc, 20); ctx.lineTo(xc, bottom); ctx.stroke(); ctx.fillStyle = tok('ok'); ctx.textAlign = 'left'; ctx.font = '600 10px "Geist Variable", system-ui'; ctx.fillText(T.straight ? 'LEFT END' : 'CROWN · mirror axis', xc + 6, 12); }
    ctx.strokeStyle = accent; ctx.beginPath(); ctx.moveTo(xe, 20); ctx.lineTo(xe, bottom); ctx.stroke();
    ctx.fillStyle = accent; ctx.textAlign = 'right'; ctx.fillText(T.straight ? 'RIGHT END' : 'GROUND CUT · foot', Math.min(xe, right) - 6, 12);
    if (T.straight) { const xm = this.xPx(T.mirrorX); if (xm > m.l && xm < right) { ctx.strokeStyle = tok('ok'); ctx.lineWidth = 1.5; ctx.setLineDash([6, 4]); ctx.beginPath(); ctx.moveTo(xm, 20); ctx.lineTo(xm, bottom); ctx.stroke(); ctx.setLineDash([]); ctx.fillStyle = tok('ok'); ctx.textAlign = 'center'; ctx.fillText('mirror · mid-length', xm, 12); } }
    ctx.lineWidth = 1;
    // cuts
    const nC = T.verts.length - 2; // seams between crown vertex and ground end
    for (let k = 1; k <= nC; k++) {
      const x = this.xPx(T.cum[k]);
      ctx.strokeStyle = `rgba(${light ? '60,62,70' : '190,200,215'},0.45)`; ctx.setLineDash([5, 4]);
      ctx.beginPath(); ctx.moveTo(x, m.t); ctx.lineTo(x, bottom); ctx.stroke(); ctx.setLineDash([]);
      const sel = this.drag && this.drag.kind === 'cut' && this.drag.k === k || (this.hover && this.hover.kind === 'cut' && this.hover.k === k);
      ctx.fillStyle = sel ? accent : muted;
      ctx.beginPath(); ctx.moveTo(x - 6, m.t - 14); ctx.lineTo(x + 6, m.t - 14); ctx.lineTo(x, m.t - 3); ctx.closePath(); ctx.fill();
      // panel length label (arc length of the panel to the left)
      const prevE = k > 1 ? T.cuts[k - 2] : 0, f = T.cuts[k - 1] - prevE;
      const xm = (this.xPx(T.cum[k - 1]) + x) / 2;
      if (x - this.xPx(T.cum[k - 1]) > (k === 1 ? 52 : 40)) { ctx.fillStyle = muted; ctx.font = '10px "Geist Mono Variable", ui-monospace, Consolas, monospace'; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.fillText(k === 1 ? f.toFixed(1) + '·2' : f.toFixed(1), xm, m.t - 20); }
    }
    // hardware chips
    ctx.textBaseline = 'middle';
    for (const it of this.items) {
      if (it.face) continue;
      const r = this.chipRect(it), spec = fallbackSpec(it.type);
      const sel = it.id === this.sel, hov = this.hover && this.hover.kind === 'item' && this.hover.id === it.id;
      ctx.fillStyle = hex(spec.color); ctx.globalAlpha = sel || hov ? 1 : 0.9;
      rr(ctx, r.x, r.y, r.w, r.h, 4); ctx.fill(); ctx.globalAlpha = 1;
      ctx.lineWidth = sel ? 2.4 : 1; ctx.strokeStyle = sel ? accent : 'rgba(0,0,0,0.45)'; rr(ctx, r.x, r.y, r.w, r.h, 4); ctx.stroke();
      if (r.w > 26) { ctx.fillStyle = luminance(spec.color) > 0.55 ? '#10151b' : '#f3f6fa'; ctx.font = '600 10px system-ui'; ctx.textAlign = 'center'; ctx.fillText(spec.short, r.x + r.w / 2, r.y + r.h / 2); }
      // anchor + mirror marks
      if (it.set === 'FOOT') { ctx.fillStyle = accent; ctx.beginPath(); ctx.moveTo(r.x + r.w - 2, r.y + r.h - 9); ctx.lineTo(r.x + r.w - 2, r.y + r.h - 1); ctx.lineTo(r.x + r.w - 10, r.y + r.h - 1); ctx.fill(); }
      if (it.mirror === 'Yes') { ctx.fillStyle = tok('ok'); ctx.fillRect(r.x + 2, r.y + 2, 5, 5); }
      if (it.mirror === 'Opposite') { ctx.strokeStyle = tok('ok'); ctx.lineWidth = 1.4; ctx.strokeRect(r.x + 2.5, r.y + 2.5, 5, 5); ctx.lineWidth = 1; }
    }
    // cap dials
    if (this.cap) {
      const c = this.cap, R = c.dd / 2;
      for (const face of ['capL', 'capR']) {
        const cy = c[face].cy, sgn = face === 'capR' ? -1 : 1;
        ctx.fillStyle = `rgba(${ink},0.05)`; ctx.beginPath(); ctx.arc(c.cx, cy, R, 0, 7); ctx.fill();
        ctx.strokeStyle = tok('ok'); ctx.lineWidth = 1.5; ctx.stroke(); ctx.lineWidth = 1;
        ctx.strokeStyle = `rgba(${ink},0.16)`; ctx.beginPath(); ctx.arc(c.cx, cy, R / 2, 0, 7); ctx.stroke();
        for (let h = 0; h < 12; h++) {
          const a = h * Math.PI / 6, x1 = c.cx + sgn * Math.sin(a) * R, y1 = cy - Math.cos(a) * R, x2 = c.cx + sgn * Math.sin(a) * R * (h % 3 ? 0.92 : 0.84), y2 = cy - Math.cos(a) * R * (h % 3 ? 0.92 : 0.84);
          ctx.strokeStyle = `rgba(${ink},${h % 3 ? 0.25 : 0.55})`; ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
          if (h % 3 === 0) { ctx.fillStyle = muted; ctx.font = '600 9px ui-monospace, Consolas, monospace'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(h), c.cx + sgn * Math.sin(a) * (R * 0.7), cy - Math.cos(a) * R * 0.7); }
        }
        ctx.fillStyle = tok('ok'); ctx.font = '600 10px "Geist Variable", system-ui'; ctx.textAlign = 'right'; ctx.textBaseline = 'alphabetic';
        ctx.fillText(face === 'capL' ? 'LEFT CAP' : 'RIGHT CAP', c.cx - R - 8, cy - 2); ctx.fillStyle = faint; ctx.font = '9px "Geist Variable", system-ui'; ctx.fillText('seen from outside', c.cx - R - 8, cy + 10);
      }
      ctx.textBaseline = 'middle';
      for (const it of this.items) {
        if (!it.face) continue;
        const r = this.chipRect(it), spec = fallbackSpec(it.type), sel = it.id === this.sel;
        ctx.fillStyle = hex(spec.color); rr(ctx, r.x, r.y, r.w, r.h, 4); ctx.fill();
        ctx.lineWidth = sel ? 2.4 : 1; ctx.strokeStyle = sel ? accent : 'rgba(0,0,0,0.45)'; rr(ctx, r.x, r.y, r.w, r.h, 4); ctx.stroke(); ctx.lineWidth = 1;
        if (r.w > 26) { ctx.fillStyle = luminance(spec.color) > 0.55 ? '#10151b' : '#f3f6fa'; ctx.font = '600 9px system-ui'; ctx.textAlign = 'center'; ctx.fillText(spec.short, r.x + r.w / 2, r.y + r.h / 2); }
        if (it.mirror === 'Yes') { ctx.fillStyle = tok('ok'); ctx.fillRect(r.x + 1, r.y + 1, 4, 4); }
        if (it.mirror === 'Opposite') { ctx.strokeStyle = tok('ok'); ctx.strokeRect(r.x + 1.5, r.y + 1.5, 4, 4); }
      }
    }
    // seam ghost
    if (this.seamTool && this.hover && this.hover.kind === 'lane') { const x = this.xPx(this.hover.L); ctx.strokeStyle = accent; ctx.lineWidth = 1.5; ctx.setLineDash([4, 3]); ctx.beginPath(); ctx.moveTo(x, m.t - 14); ctx.lineTo(x, bottom); ctx.stroke(); ctx.setLineDash([]); ctx.lineWidth = 1; }
    // placement ghost
    const ghostType = this.dragType || this.tool;
    if (ghostType && this.hover && this.hover.kind === 'lane' && this.hover.cap && this.cap) {
      const spec = fallbackSpec(ghostType), p = this.capPos(this.hover.cap.face, this.hover.cap.rad, this.hover.hour), w = Math.max(16, (spec.foot || 70) * this.cap.k), h = Math.min(18, w);
      ctx.globalAlpha = 0.6; ctx.fillStyle = hex(spec.color); rr(ctx, p.x - w / 2, p.y - h / 2, w, h, 4); ctx.fill(); ctx.globalAlpha = 1;
      ctx.strokeStyle = accent; ctx.setLineDash([3, 3]); rr(ctx, p.x - w / 2, p.y - h / 2, w, h, 4); ctx.stroke(); ctx.setLineDash([]);
    } else if (ghostType && this.hover && this.hover.kind === 'lane') {
      const spec = fallbackSpec(ghostType), w = Math.max(16, (spec.foot || 70) * this.scale), x = this.xPx(this.hover.L) - w / 2, y = m.t + (this.hover.hour + 0.13) * lh;
      ctx.globalAlpha = 0.6; ctx.fillStyle = hex(spec.color); rr(ctx, x, y, w, lh * 0.74, 4); ctx.fill(); ctx.globalAlpha = 1;
      ctx.strokeStyle = accent; ctx.setLineDash([3, 3]); rr(ctx, x, y, w, lh * 0.74, 4); ctx.stroke(); ctx.setLineDash([]);
    }
    // tooltip
    if (this.hover && this.hover.kind === 'item') {
      const it = this.items.find((i) => i.id === this.hover.id);
      if (it && it.face) tip(ctx, this.hover.px, this.hover.py, [`${it.type}`, `${it.face === 'capL' ? 'left' : 'right'} cap · radius ${it.dist.toFixed(1)} mm`, `hour ${it.hour} · spin ${it.dir} · mirror ${it.mirror}`], this.W);
      else if (it) tip(ctx, this.hover.px, this.hover.py, [`${it.type}`, `${T.straight ? (it.set === 'CTR' ? 'from left end' : 'from right end') : (it.set === 'CTR' ? 'from crown' : 'from foot')}: ${it.dist.toFixed(1)} mm`, `hour ${it.hour} · spin ${it.dir} · mirror ${it.mirror}`], this.W);
    } else if (this.hover && this.hover.kind === 'lane' && this.hover.cap) {
      tip(ctx, this.hover.px, this.hover.py, [`${this.hover.cap.face === 'capL' ? 'Left' : 'Right'} cap`, `radius ${this.hover.cap.rad.toFixed(1)} mm · hour ${this.hover.hour}`], this.W);
    } else if (this.hover && this.hover.kind === 'lane') {
      tip(ctx, this.hover.px, this.hover.py, T.straight ? [`${this.hover.L.toFixed(1)} mm from left end`, `${(T.total - this.hover.L).toFixed(1)} mm from right end · hour ${this.hover.hour}`] : [`${this.hover.L.toFixed(1)} mm from crown`, `${(T.total - this.hover.L).toFixed(1)} mm from foot · hour ${this.hover.hour}`], this.W);
    }
    ctx.fillStyle = faint; ctx.font = '10px "Geist Variable", system-ui'; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    ctx.fillText('distance along ruler (mm) — wheel: zoom · drag background: pan · double-click: fit', m.l, this.H - 3);
  }

  pos(e) { const b = this.c.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; }
  laneAt(px, py) {
    const c = this.capAt(px, py); if (c) return c;
    if (!this.T || px < this.m.l || px > this.W - this.m.r || py < this.m.t || py > this.H - this.m.b) return null;
    return { kind: 'lane', L: this.snapL(this.mmAt(px)), hour: this.yHour(py) };
  }
  hit(px, py) {
    const T = this.T; if (!T) return null;
    if (py < this.m.t && py > this.m.t - 22) {
      for (let k = 1; k <= T.verts.length - 2; k++) if (Math.abs(this.xPx(T.cum[k]) - px) < 8) return { kind: 'cut', k };
    }
    for (let i = this.items.length - 1; i >= 0; i--) {
      const r = this.chipRect(this.items[i]);
      if (px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h) return { kind: 'item', id: this.items[i].id };
    }
    const cp = this.capAt(px, py); if (cp) return cp;
    if (px >= this.m.l && px <= this.W - this.m.r && py >= this.m.t && py <= this.H - this.m.b) return { kind: 'lane', L: this.snapL(this.mmAt(px)), hour: this.yHour(py) };
    return null;
  }
  onMove(e) {
    const [px, py] = this.pos(e);
    if (this.drag) {
      if (this.drag.kind === 'item') { const c = this.capAt(px, py); if (c) { this.hooks.onDrag(this.drag.id, 0, c.hour, c.cap); this.drag.moved = true; } else if (px <= this.W - this.m.r) { this.hooks.onDrag(this.drag.id, this.snapL(this.mmAt(px)), this.yHour(py)); this.drag.moved = true; } }
      else if (this.drag.kind === 'cut') { this.hooks.onCutDrag(this.drag.k, this.drag.E0 + (px - this.drag.px0) / this.scale, false); this.drag.moved = true; }
      else if (this.drag.kind === 'pan') { this.x0 = this.drag.x0 - (px - this.drag.px0) / this.scale; this.userView = true; this.draw(); }
      return;
    }
    const h = this.hit(px, py);
    this.hover = h ? { ...h, px, py } : null;
    this.c.style.cursor = h ? (h.kind === 'item' ? 'grab' : h.kind === 'cut' ? 'ew-resize' : this.seamTool ? 'col-resize' : this.tool ? 'copy' : 'default') : 'default';
    this.hooks.onHover && this.hooks.onHover(h && h.kind === 'lane' ? { L: h.L, hour: h.hour, cap: h.cap } : null);
    this.draw();
  }
  onDown(e) {
    if (!this.T || (e.button !== 0 && e.button !== 2)) return;
    const [px, py] = this.pos(e); const h = this.hit(px, py);
    if (e.button === 2) { // right button: drag a seam handle (a plain right-click still opens the menu)
      if (h && h.kind === 'cut') { this.hooks.onCutStart && this.hooks.onCutStart(h.k); this.drag = { kind: 'cut', k: h.k, px0: px, E0: this.T.cuts[h.k - 1], moved: false, right: true }; }
      return;
    }
    if (h && h.kind === 'item') { this.hooks.onPick(h.id); this.hooks.onDragStart && this.hooks.onDragStart(h.id); this.drag = { kind: 'item', id: h.id, moved: false }; this.c.style.cursor = 'grabbing'; }
    else if (h && h.kind === 'cut') { this.hooks.onCutStart && this.hooks.onCutStart(h.k); this.drag = { kind: 'cut', k: h.k, px0: px, E0: this.T.cuts[h.k - 1], moved: false }; }
    else if (h && h.kind === 'lane' && this.seamTool) { if (!h.cap) this.hooks.onSeam && this.hooks.onSeam(h.L); }
    else if (h && h.kind === 'lane' && this.tool) this.hooks.onPlace(this.tool, h.L, h.hour, h.cap);
    else { this.hooks.onPick(null); this.drag = { kind: 'pan', px0: px, x0: this.x0 }; }
  }
  onUp() {
    if (!this.drag) return;
    const d = this.drag; this.drag = null; if (d.right && d.moved) this.suppressCtx = true;
    if (d.kind === 'item' && d.moved) this.hooks.onDragEnd(d.id);
    if (d.kind === 'cut' && d.moved) this.hooks.onCutDrag(d.k, null, true);
    this.c.style.cursor = 'default';
  }
  onWheel(e) {
    e.preventDefault();
    const [px] = this.pos(e); const mm = this.mmAt(px);
    this.scale = Math.max(0.03, Math.min(6, this.scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
    this.x0 = mm - (px - this.m.l) / this.scale; this.userView = true; this.draw();
  }
}

function rr(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }
function luminance(c) { const r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255; return (0.299 * r + 0.587 * g + 0.114 * b) / 255; }
function tip(ctx, x, y, lines, W) {
  ctx.font = '11px "Geist Variable", system-ui'; const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 16, h = lines.length * 15 + 10;
  const tx = Math.min(x + 14, W - w - 6), ty = Math.max(4, y - h - 8);
  ctx.fillStyle = tok('raised'); ctx.strokeStyle = tok('line'); rr(ctx, tx, ty, w, h, 6); ctx.fill(); ctx.stroke();
  ctx.textAlign = 'left'; ctx.textBaseline = 'top'; lines.forEach((l, i) => { ctx.fillStyle = i ? tok('muted') : tok('text'); ctx.fillText(l, tx + 8, ty + 6 + i * 15); });
}
