import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import { itemFrames, locate, itemL, rulerAt, capLocate } from './model.js';
import { hardwareGeometry, hardwareMaterial, fallbackSpec } from './hardware.js';

const RING = 44;

export class View3D {
  constructor(el, hooks) {
    this.el = el; this.hooks = hooks;
    this.T = null; this.items = []; this.sel = null; this.opts = { xray: false, hours: true, grid: true, labels: true };
    const r = this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    r.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.light = document.documentElement.dataset.theme === 'light';
    r.setClearColor(this.light ? 0xecece8 : 0x0b0c0e);
    el.appendChild(r.domElement);
    r.domElement.style.display = 'block';
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(this.light ? 0xecece8 : 0x0b0c0e, 14000, 40000);
    this.camera = new THREE.PerspectiveCamera(32, 1, 20, 90000);
    this.controls = new OrbitControls(this.camera, r.domElement);
    this.controls.enableDamping = true; this.controls.dampingFactor = 0.12;
    this.controls.addEventListener('change', () => this.dirty());
    this.scene.add(new THREE.HemisphereLight(0xdfe9ff, 0x2a2f38, 1.35));
    const key = new THREE.DirectionalLight(0xffffff, 2.4); key.position.set(3000, 5000, 6000); this.scene.add(key);
    const rim = new THREE.DirectionalLight(0x8fb8ff, 1.1); rim.position.set(-4000, 2000, -5000); this.scene.add(rim);
    this.world = new THREE.Group(); this.scene.add(this.world);
    this.tubeGroup = new THREE.Group(); this.hwGroup = new THREE.Group(); this.guides = new THREE.Group();
    this.world.add(this.tubeGroup, this.hwGroup, this.guides);
    this.gridGroup = new THREE.Group(); this.scene.add(this.gridGroup);
    this.ghost = null; this.tool = null; this.drag = null; this.hover = null;
    this.ray = new THREE.Raycaster(); this.mouse = new THREE.Vector2();
    const dom = r.domElement;
    dom.addEventListener('pointermove', (e) => this.onMove(e));
    dom.addEventListener('pointerdown', (e) => this.onDown(e));
    window.addEventListener('pointerup', (e) => this.onUp(e));
    dom.addEventListener('contextmenu', (e) => { e.preventDefault(); const id = this.hitItem(e), h = this.hitTube(e); this.hooks.onContext && this.hooks.onContext(id != null ? { kind: 'item', id } : h ? { kind: 'lane', ...this.pack(h, e) } : null, e.clientX, e.clientY, h ? this.snap(h.L, e) : null); });
    dom.addEventListener('dragover', (e) => {
      const type = this.hooks.dragType && this.hooks.dragType(); if (!type || !this.T) return;
      e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
      const h = this.hitTube(e);
      if (h) { const q = this.pack(h, e); this.setGhost(type, q.L, q.hour, q.cap); this.hooks.onHover && this.hooks.onHover(q); this.dirty(); } else this.clearGhost();
    });
    dom.addEventListener('dragleave', () => this.clearGhost());
    dom.addEventListener('drop', (e) => {
      e.preventDefault(); const type = this.hooks.dragType && this.hooks.dragType(); this.clearGhost();
      const h = type && this.hitTube(e); if (h) { const q = this.pack(h, e); this.hooks.onPlace(type, q.L, q.hour, q.cap); }
    });
    dom.addEventListener('pointerleave', () => { this.clearGhost(); this.hooks.onHover && this.hooks.onHover(null); });
    new ResizeObserver(() => this.resize()).observe(el);
    this.resize();
    this._raf = false;
    this.dirty();
  }

  dirty() { if (this._raf) return; this._raf = true; requestAnimationFrame(() => { this._raf = false; this.controls.update(); this.renderer.render(this.scene, this.camera); }); }
  resize() {
    const w = this.el.clientWidth || 300, h = this.el.clientHeight || 300;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = w + 'px'; this.renderer.domElement.style.height = h + 'px';
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix(); this.dirty();
  }
  setTheme(light) {
    this.light = light; const c = light ? 0xecece8 : 0x0b0c0e;
    this.renderer.setClearColor(c); this.scene.fog.color.setHex(c);
    if (this.T) this.setTube(this.T, false); else this.dirty();
  }
  setOptions(o) { Object.assign(this.opts, o); this.applyOptions(); this.dirty(); }
  applyOptions() {
    if (this.tubeMat) { this.tubeMat.transparent = this.opts.xray; this.tubeMat.opacity = this.opts.xray ? 0.28 : 1; this.tubeMat.depthWrite = !this.opts.xray; this.tubeMat.needsUpdate = true; }
    this.guides.visible = this.opts.hours; this.gridGroup.visible = this.opts.grid;
  }

  // ------------------------------------------------------------- tube
  setTube(T, fit) {
    this.T = T;
    for (const g of [this.tubeGroup, this.guides, this.gridGroup]) { while (g.children.length) { const c = g.children.pop(); c.geometry && c.geometry.dispose(); } }
    const v = T.verts; if (v.length < 2) { this.dirty(); return; }
    // ring centres + miter normals along the left leg
    const chordN = [];
    for (let k = 0; k < v.length - 1; k++) {
      const dx = v[k].x - v[k + 1].x, dy = v[k].y - v[k + 1].y, l = Math.hypot(dx, dy) || 1;
      chordN.push([-dy / l * (T.nsign || 1), dx / l * (T.nsign || 1)]);
    }
    const rings = v.map((p, k) => {
      let n;
      if (k === 0) n = [0, 1];
      else if (k === v.length - 1) n = chordN[k - 1];
      else { const a = chordN[k - 1], b = chordN[k]; const s = [a[0] + b[0], a[1] + b[1]]; const l = Math.hypot(s[0], s[1]) || 1; n = [s[0] / l, s[1] / l]; }
      return { p, n, c: [p.x - n[0] * T.r, p.y - n[1] * T.r] };
    });
    const ringPt = (rg, th, mirror) => {
      const x = rg.c[0] + T.r * Math.cos(th) * rg.n[0];
      const y = rg.c[1] + T.r * Math.cos(th) * rg.n[1];
      const z = T.r * Math.sin(th);
      return [mirror ? 2 * (T.mirrorX || 0) - x : x, y, z];
    };
    const pos = [], idx = [];
    const addLeg = (mirror) => {
      const base = pos.length / 3;
      rings.forEach((rg) => { for (let i = 0; i < RING; i++) pos.push(...ringPt(rg, (i / RING) * Math.PI * 2, mirror)); });
      for (let k = 0; k < rings.length - 1; k++) for (let i = 0; i < RING; i++) {
        const a = base + k * RING + i, b = base + k * RING + (i + 1) % RING, c = a + RING, d = b + RING;
        if (mirror) idx.push(a, b, c, b, d, c); else idx.push(a, c, b, b, c, d);
      }
      // end cap (straight tubes get separate cap discs that can carry hardware)
      if (T.straight) return;
      const last = rings[rings.length - 1];
      const ci = pos.length / 3; pos.push(last.c[0] * (mirror ? -1 : 1), last.c[1], 0);
      const lb = base + (rings.length - 1) * RING;
      for (let i = 0; i < RING; i++) { const a = lb + i, b = lb + (i + 1) % RING; if (mirror) idx.push(ci, b, a); else idx.push(ci, a, b); }
    };
    addLeg(false); if (!T.straight) addLeg(true);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
    this.tubeMat = new THREE.MeshPhysicalMaterial({ color: 0xe8ecf2, roughness: 0.5, metalness: 0, clearcoat: 0.25, side: THREE.DoubleSide });
    this.tubeMesh = new THREE.Mesh(g, this.tubeMat);
    this.tubeGroup.add(this.tubeMesh);
    this.capMeshes = [];
    if (T.straight) for (const face of ['capL', 'capR']) {
      const cg = new THREE.CircleGeometry(T.r, 72); cg.rotateY(face === 'capR' ? Math.PI / 2 : -Math.PI / 2); cg.translate(face === 'capR' ? T.total : 0, T.D - T.r, 0);
      const cm = new THREE.Mesh(cg, this.tubeMat); cm.userData.face = face; this.tubeGroup.add(cm); this.capMeshes.push(cm);
      const rim = []; for (let i = 0; i <= 72; i++) { const a = (i / 72) * Math.PI * 2; rim.push(new THREE.Vector3(face === 'capR' ? T.total : 0, T.D - T.r + T.r * Math.cos(a), T.r * Math.sin(a))); }
      this.tubeGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(rim), new THREE.LineBasicMaterial({ color: 0x59c8b6, transparent: true, opacity: 0.7 })));
    }
    // panel seams (cuts) + ground end rings
    const seam = new THREE.LineBasicMaterial({ color: 0x1b2430 });
    const seamAccent = new THREE.LineBasicMaterial({ color: 0xffb454 });
    rings.forEach((rg, k) => {
      if (k === 0) return;
      for (const mirror of T.straight ? [false] : [false, true]) {
        const pts = []; for (let i = 0; i <= RING; i++) pts.push(new THREE.Vector3(...ringPt(rg, (i / RING) * Math.PI * 2, mirror)));
        this.tubeGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), k === rings.length - 1 ? seamAccent : seam));
      }
    });
    // hour guide lines (0..11) running foot to foot through the crown
    for (let h = 0; h < 12; h++) {
      const th = (h * 30 * Math.PI) / 180;
      const pts = [];
      for (let k = rings.length - 1; k >= 0; k--) pts.push(new THREE.Vector3(...ringPt(rings[k], th, false)));
      if (!T.straight) for (let k = 1; k < rings.length; k++) pts.push(new THREE.Vector3(...ringPt(rings[k], th, true)));
      const major = h % 3 === 0;
      this.guides.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: major ? 0x59c8b6 : 0x3b4b57, transparent: true, opacity: major ? 0.6 : 0.4 })));
    }
    // ghost of the smooth catenary + ground
    const cp = [];
    if (T.straight) { cp.push(new THREE.Vector3(0, 0, 0), new THREE.Vector3(T.B, 0, 0)); } else
    for (let i = 0; i <= 120; i++) { const x = -T.B / 2 + (T.B * i) / 120; cp.push(new THREE.Vector3(x, (T.a + T.H) - T.a * Math.cosh(x / T.a), 0)); }
    this.gridGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(cp), new THREE.LineDashedMaterial({ color: 0x5b6b7a, dashSize: 40, gapSize: 30 })));
    this.gridGroup.children[0].computeLineDistances();
    const gs = Math.max(T.B * (T.straight ? 1.6 : 2.4), 8000), grid = new THREE.GridHelper(gs, Math.round(gs / 500), this.light ? 0xc9c8c1 : 0x2a2c32, this.light ? 0xdcdbd4 : 0x1b1c20);
    grid.position.y = -1; if (T.straight) grid.position.x = T.B / 2; this.gridGroup.add(grid);
    if (T.straight) { // mid-length mirror plane marker
      const pts = []; for (let i = 0; i <= RING; i++) { const th = (i / RING) * Math.PI * 2; pts.push(new THREE.Vector3(T.mirrorX, T.D / 2 + T.r * 1.35 * Math.cos(th), T.r * 1.35 * Math.sin(th))); }
      this.tubeGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineDashedMaterial({ color: 0x59c8b6, dashSize: 30, gapSize: 20 })));
      this.tubeGroup.children[this.tubeGroup.children.length - 1].computeLineDistances();
    }
    this.applyOptions();
    if (fit) this.view('iso');
    this.dirty();
  }

  // ------------------------------------------------------------- hardware
  setItems(items, sel) {
    this.items = items; this.sel = sel;
    while (this.hwGroup.children.length) { const m = this.hwGroup.children.pop(); m.material && m.material.dispose && m.material.dispose(); }
    if (!this.T || this.T.verts.length < 2) { this.dirty(); return; }
    for (const it of items) {
      const frames = itemFrames(this.T, it);
      const spec = fallbackSpec(it.type);
      for (const f of frames) {
        const m = new THREE.Mesh(hardwareGeometry(it.type), hardwareMaterial(it.type, { selected: it.id === sel }));
        m.matrixAutoUpdate = false;
        m.matrix.makeBasis(new THREE.Vector3(...f.x), new THREE.Vector3(...f.y), new THREE.Vector3(...f.z)).setPosition(...f.o);
        m.userData = { itemId: it.id, leg: f.leg };
        this.hwGroup.add(m);
        if (it.id === sel) { const mk = this.makeMarker(f, (spec.foot || 70) * 0.62, true); mk.userData.itemId = it.id; this.hwGroup.add(mk); }
      }
    }
    this.dirty();
  }

  // ------------------------------------------------------------- picking
  setTool(type) { this.tool = type; if (!type) this.clearGhost(); }
  setNdc(e) {
    const b = this.renderer.domElement.getBoundingClientRect();
    this.mouse.set(((e.clientX - b.left) / b.width) * 2 - 1, -((e.clientY - b.top) / b.height) * 2 + 1);
    this.ray.setFromCamera(this.mouse, this.camera);
  }
  hitTube(e) {
    if (!this.tubeMesh) return null;
    this.setNdc(e);
    const h = this.ray.intersectObjects([this.tubeMesh, ...(this.capMeshes || [])], false)[0];
    if (!h) return null;
    if (h.object.userData.face) { const c = capLocate(this.T, h.point.toArray(), h.object.userData.face); return { L: 0, hour: c.hour, face: c.face, rad: c.rad, point: h.point }; }
    const p = h.point.toArray(); if (!this.T.straight && p[0] > 0) p[0] = -p[0];
    const loc = locate(this.T, p);
    return loc && { L: loc.L, hour: loc.hour, point: h.point };
  }
  hitItem(e) {
    this.setNdc(e);
    const h = this.ray.intersectObjects(this.hwGroup.children.filter((m) => m.isMesh && m.geometry.type !== 'RingGeometry'), false)[0];
    if (!h) return null;
    // only counts if nothing of the tube is in front of it
    const t = this.ray.intersectObjects([this.tubeMesh, ...(this.capMeshes || [])], false)[0];
    if (t && t.distance < h.distance - 8) return null;
    return h.object.userData.itemId;
  }
  // Beacon: two rings on the surface plus a pin standing out along the surface normal. Drawn on top of
  // everything, so the part is easy to find from any angle and at any zoom.
  makeMarker(f, size, strong) {
    const g = new THREE.Group(); g.matrixAutoUpdate = false;
    g.matrix.makeBasis(new THREE.Vector3(...f.x), new THREE.Vector3(...f.y), new THREE.Vector3(...f.z)).setPosition(...f.o);
    const col = 0xf5a524, mat = (o) => new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide, transparent: true, opacity: o, depthTest: false });
    const inner = new THREE.Mesh(new THREE.RingGeometry(size * 0.95, size * 1.1, 56), mat(1));
    const halo = new THREE.Mesh(new THREE.RingGeometry(size * 1.5, size * 1.58, 56), mat(0.55));
    const disc = new THREE.Mesh(new THREE.CircleGeometry(size * 1.1, 56), mat(strong ? 0.16 : 0.1));
    const pinLen = size * 4.2;
    const pin = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, pinLen)]), new THREE.LineBasicMaterial({ color: col, depthTest: false }));
    const bead = new THREE.Mesh(new THREE.SphereGeometry(size * 0.14, 16, 12), mat(1)); bead.position.set(0, 0, pinLen);
    for (const m of [disc, inner, halo, pin, bead]) { m.renderOrder = 10; g.add(m); }
    g.userData.halo = halo; g.userData.bead = bead; g.userData.base = g.matrix.clone(); g.userData.size = size;
    (this.pulsers = this.pulsers || []).push(g);
    this.startPulse();
    return g;
  }
  startPulse() {
    if (this._pulsing) return; this._pulsing = true;
    const loop = (t) => {
      this.pulsers = (this.pulsers || []).filter((g) => g.parent);
      if (!this.pulsers.length) { this._pulsing = false; return; }
      const k = 0.5 + 0.5 * Math.sin(t / 260);
      // keep the beacon at least ~22 px across on screen, however far the camera is
      const wpp = 2 * Math.tan(this.camera.fov * Math.PI / 360) / Math.max(1, this.renderer.domElement.clientHeight);
      for (const g of this.pulsers) {
        const o = new THREE.Vector3().setFromMatrixPosition(g.userData.base), sc = Math.max(1, 22 * wpp * this.camera.position.distanceTo(o) / g.userData.size);
        g.matrix.copy(g.userData.base).scale(new THREE.Vector3(sc, sc, sc)); g.matrixWorldNeedsUpdate = true;
      }
      for (const g of this.pulsers) { g.userData.halo.scale.setScalar(1 + 0.22 * k); g.userData.halo.material.opacity = 0.75 - 0.5 * k; g.userData.bead.scale.setScalar(1 + 0.35 * k); }
      this.renderer.render(this.scene, this.camera); requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }
  setGhost(type, L, hour, cap) {
    this.clearGhost();
    if (!type || !this.T) return;
    const frames = itemFrames(this.T, cap ? { set: 'CTR', face: cap.face, dist: cap.rad, hour, type, dir: '00:00', mirror: 'No' } : { set: 'CTR', dist: L, hour, type, dir: '00:00', mirror: 'No' });
    if (!frames.length) return;
    const f = frames[0];
    const m = new THREE.Mesh(hardwareGeometry(type), hardwareMaterial(type, { ghost: true }));
    m.matrixAutoUpdate = false; m.matrix.makeBasis(new THREE.Vector3(...f.x), new THREE.Vector3(...f.y), new THREE.Vector3(...f.z)).setPosition(...f.o);
    const grp = new THREE.Group(); grp.add(m); grp.add(this.makeMarker(f, (fallbackSpec(type).foot || 70) * 0.62, false));
    grp.userData.dispose = () => m.material.dispose();
    this.ghost = grp; this.world.add(grp);
  }
  clearGhost() { if (this.ghost) { this.world.remove(this.ghost); this.ghost.userData.dispose && this.ghost.userData.dispose(); this.ghost = null; this.dirty(); } }

  snapR(r, e) { const s = e.shiftKey ? 0.1 : this.hooks.snap ? this.hooks.snap() : 1; return Math.max(0, Math.min(this.T.r, Math.round(r / s) * s)); }
  pack(h, e) { return { L: this.snap(h.L, e), hour: h.hour, cap: h.face ? { face: h.face, rad: this.snapR(h.rad, e) } : null }; }
  snap(L, e) { const s = e.shiftKey ? 0.1 : this.hooks.snap ? this.hooks.snap() : 1; return Math.max(0, Math.min(this.T.total, Math.round(L / s) * s)); }

  onMove(e) {
    if (!this.T) return;
    if (this.drag) {
      const h = this.hitTube(e);
      if (h) { const q = this.pack(h, e); this.hooks.onDrag(this.drag.id, q.L, q.hour, q.cap); this.drag.moved = true; }
      return;
    }
    if (this.tool) {
      const h = this.hitTube(e);
      if (h) { const q = this.pack(h, e); this.setGhost(this.tool, q.L, q.hour, q.cap); this.hooks.onHover && this.hooks.onHover(q); this.dirty(); }
      else this.clearGhost();
    } else {
      const id = this.hitItem(e);
      this.renderer.domElement.style.cursor = id ? 'grab' : 'default';
      if (this.hooks.onHover) { const h = this.hitTube(e); this.hooks.onHover(h && this.pack(h, e)); }
    }
  }
  onDown(e) {
    if (e.button !== 0 || !this.T) return;
    this.downAt = [e.clientX, e.clientY];
    if (this.tool) {
      const h = this.hitTube(e);
      if (h) { const q = this.pack(h, e); this.hooks.onPlace(this.tool, q.L, q.hour, q.cap); e.preventDefault(); }
      return;
    }
    const id = this.hitItem(e);
    if (id != null) {
      this.hooks.onPick(id);
      this.drag = { id, moved: false };
      this.controls.enabled = false;
      this.renderer.domElement.style.cursor = 'grabbing';
      this.hooks.onDragStart && this.hooks.onDragStart(id);
    }
  }
  onUp(e) {
    if (this.drag) {
      this.controls.enabled = true; this.renderer.domElement.style.cursor = 'default';
      if (this.drag.moved) this.hooks.onDragEnd(this.drag.id);
      this.drag = null;
    } else if (this.downAt && !this.tool && Math.hypot(e.clientX - this.downAt[0], e.clientY - this.downAt[1]) < 4 && e.target === this.renderer.domElement) {
      if (this.hitItem(e) == null) this.hooks.onPick(null);
    }
    this.downAt = null;
  }

  // ------------------------------------------------------------- camera
  view(name) {
    const T = this.T; if (!T) return;
    const c = T.straight ? new THREE.Vector3(T.B / 2, T.D / 2, 0) : new THREE.Vector3(0, T.H * 0.5, 0);
    const R = T.straight ? Math.max(T.B * 0.62, 900) : Math.max(T.B, T.H * 1.4) * 1.25;
    const dirs = { front: [0, 0.03, 1], top: [0, 1, 0.001], side: [1, 0.1, 0], iso: [0.75, 0.55, 1], back: [0, 0.03, -1] };
    const d = new THREE.Vector3(...(dirs[name] || dirs.iso)).normalize();
    this.camera.position.copy(c).addScaledVector(d, R * 1.35);
    this.controls.target.copy(c); this.camera.up.set(0, 1, 0);
    if (name === 'top') this.camera.up.set(0, 0, -1);
    this.camera.lookAt(c); this.controls.update(); this.dirty();
  }
  focusItem(it) {
    if (!it || !this.T) return;
    const f = itemFrames(this.T, it)[0]; if (!f) return;
    const t = new THREE.Vector3(...f.o);
    const off = this.camera.position.clone().sub(this.controls.target);
    this.controls.target.copy(t); this.camera.position.copy(t).add(off.setLength(Math.min(off.length(), 2600)));
    this.controls.update(); this.dirty();
  }
}
