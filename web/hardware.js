import * as THREE from 'three';

// Hardware catalogue. `block` is the Rhino block definition the geometry was
// taken from (data/hardware_blocks.json, local frame: XY on the tube surface,
// +Z outward). Entries without a dedicated block use an approximate stand-in.
export const CATALOG = {
  'NUT30/10M8':        { label: 'Nut Ø30 · M8',      short: 'NUT',  block: '3D NUT30',             color: 0xbac3cd, sets: ['CTR', 'FOOT'], foot: 56 },
  'GUY200':            { label: 'Guy anchor 200',    short: 'GUY',  block: 'Block 04',             color: 0xf0a63a, sets: ['CTR'],         foot: 96, approx: true },
  'STRAP20/340':       { label: 'Strap 20 / 340',    short: 'STR',  block: '3D STRAP20/340',       color: 0x39424d, sets: ['CTR', 'FOOT'], foot: 80 },
  'STRAP40/620':       { label: 'Strap 40 / 620',    short: 'S40',  block: '3D STRAP20/340',       color: 0x39424d, sets: ['CTR'],         foot: 120, scale: [1.5, 1.5, 1], approx: true },
  'IPV-RED':           { label: 'Inlet valve · red', short: 'IPV',  block: '3D IPV RED',           color: 0xe5484d, sets: ['CTR', 'FOOT'], foot: 96 },
  'IPV-BLUE':          { label: 'Inlet valve · blue',short: 'IPV',  block: '3D IPV RED',           color: 0x4c8dff, sets: ['CTR', 'FOOT'], foot: 96, approx: true },
  'OPV':               { label: 'Outlet valve',      short: 'OPV',  block: '3D OPV BLACK',         color: 0x2b2f36, sets: ['CTR', 'FOOT'], foot: 96 },
  'EVF':               { label: 'Eq. valve · F',     short: 'EVF',  block: 'EQF',                  color: 0x41c7a6, sets: ['CTR'],         foot: 80 },
  'EVM':               { label: 'Eq. valve · M',     short: 'EVM',  block: 'EQF',                  color: 0x7fd6f2, sets: ['CTR'],         foot: 80, approx: true },
  'VELCRO100/360LOOP': { label: 'Velcro 100 / 360',  short: 'VEL',  block: '3D VELCRO200/414LOOP', color: 0xc9a227, sets: ['CTR', 'FOOT'], foot: 98, approx: true },
  'VELCRO50/530LOOP':  { label: 'Velcro 50 / 530',   short: 'V50',  block: '3D VELCRO200/414LOOP', color: 0xd9b84a, sets: ['FOOT'],        foot: 98, scale: [0.6, 1, 1], approx: true },
  'CARMO-S':           { label: 'Carabiner mount · S', short: 'CRS', block: 'Block 02',            color: 0xa78bfa, sets: ['CTR'],         foot: 62, approx: true },
  'CARMO-D':           { label: 'Carabiner mount · D', short: 'CRD', block: 'Block 03',            color: 0x8b6cf0, sets: ['CTR'],         foot: 96, approx: true },
  'LABEL43/80':        { label: 'Label 43 × 80',     short: 'LBL',  block: null,                   color: 0xf4f1e8, sets: ['FOOT'],        foot: 80, box: [80, 43, 1.5], approx: true },
};

export const fallbackSpec = (type) => CATALOG[type] || { label: type, short: type.slice(0, 3), block: null, color: 0x9aa4b2, sets: ['CTR', 'FOOT'], foot: 70, box: [60, 60, 6], approx: true };

let BLOCKS = null;
export async function loadBlocks() {
  const r = await fetch('data/hardware_blocks.json');
  BLOCKS = await r.json();
  return BLOCKS;
}

const geomCache = new Map();
export function hardwareGeometry(type) {
  if (geomCache.has(type)) return geomCache.get(type);
  const spec = fallbackSpec(type);
  let g;
  const blk = spec.block && BLOCKS && BLOCKS[spec.block];
  if (blk && blk.meshes.length) {
    const pos = [];
    for (const m of blk.meshes) {
      const v = m.v;
      for (let i = 0; i < m.f.length; i++) {
        const k = m.f[i] * 3;
        pos.push(v[k], v[k + 1], v[k + 2]);
      }
    }
    g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    if (spec.scale) g.scale(...spec.scale);
    g.computeVertexNormals();
  } else {
    const [w, h, d] = spec.box || [60, 60, 6];
    g = new THREE.BoxGeometry(w, h, d);
    g.translate(0, 0, d / 2);
  }
  geomCache.set(type, g);
  return g;
}

export function hardwareMaterial(type, opts = {}) {
  const spec = fallbackSpec(type);
  return new THREE.MeshStandardMaterial({
    color: spec.color, roughness: 0.42, metalness: 0.15, flatShading: true,
    emissive: opts.selected || opts.ghost ? 0xf5a524 : 0x000000, emissiveIntensity: opts.selected ? 0.8 : opts.ghost ? 0.65 : 0,
    transparent: !!opts.ghost, opacity: opts.ghost ? 0.92 : 1, side: THREE.DoubleSide,
  });
}

// small rendered thumbnails for the palette
export function renderThumbs(types) {
  const out = {};
  const size = 120;
  const r = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  r.setSize(size, size, false);
  r.setPixelRatio(1);
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x445066, 1.7));
  const dl = new THREE.DirectionalLight(0xffffff, 2.2); dl.position.set(1, 1.2, 2); scene.add(dl);
  const cam = new THREE.PerspectiveCamera(30, 1, 1, 5000);
  for (const t of types) {
    const g = hardwareGeometry(t);
    g.computeBoundingBox();
    const m = new THREE.Mesh(g, hardwareMaterial(t));
    scene.add(m);
    const bb = g.boundingBox, c = bb.getCenter(new THREE.Vector3()), s = bb.getSize(new THREE.Vector3());
    const R = Math.max(s.x, s.y, s.z * 1.3, 20);
    m.position.copy(c).multiplyScalar(-1);
    cam.position.set(R * 1.15, -R * 1.25, R * 1.45);
    cam.up.set(0, 0, 1);
    cam.lookAt(0, 0, 0);
    r.setClearColor(0x000000, 0);
    r.render(scene, cam);
    out[t] = r.domElement.toDataURL('image/png');
    scene.remove(m);
  }
  r.dispose();
  return out;
}
