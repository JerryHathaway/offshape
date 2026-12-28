// Run with: npm test. Checks that the export path gives closed, manifold solids.
import Module from 'manifold-3d';
import * as THREE from 'three';
import { buildProject, hangerProject, defaultProject, newPrimitiveFeature } from '../engine.js';
import { buildManifold, manifoldBox, manifoldToSTL, orientMatrix } from '../watertight.js';

let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fails++; };
const wasm = await Module();
wasm.setup();

// Parse a binary STL buffer: size, signed volume, and edge counts after welding on a 1e-4 grid.
function inspect(buf) {
  const dv = new DataView(buf);
  const n = dv.getUint32(80, true);
  const key = (x, y, z) => Math.round(x * 1e4) + ',' + Math.round(y * 1e4) + ',' + Math.round(z * 1e4);
  const edges = new Map();
  const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
  let vol = 0;
  for (let t = 0; t < n; t++) {
    const o = 84 + t * 50 + 12;
    const P = [0, 1, 2].map((k) => [0, 4, 8].map((d) => dv.getFloat32(o + k * 12 + d, true)));
    for (const p of P) for (let i = 0; i < 3; i++) { mn[i] = Math.min(mn[i], p[i]); mx[i] = Math.max(mx[i], p[i]); }
    vol += (P[0][0] * (P[1][1] * P[2][2] - P[1][2] * P[2][1]) - P[0][1] * (P[1][0] * P[2][2] - P[1][2] * P[2][0]) + P[0][2] * (P[1][0] * P[2][1] - P[1][1] * P[2][0])) / 6;
    const ks = P.map((p) => key(...p));
    for (let k = 0; k < 3; k++) {
      const a = ks[k], b = ks[(k + 1) % 3];
      const e = a < b ? a + '|' + b : b + '|' + a;
      edges.set(e, (edges.get(e) || 0) + 1);
    }
  }
  let open = 0, bad = 0;
  for (const c of edges.values()) { if (c === 1) open++; else if (c !== 2) bad++; }
  return { n, size: mx.map((v, i) => v - mn[i]), zmin: mn[2], volume: Math.abs(vol), open, bad };
}

const F = (s, id, o = {}) => ({ ...newPrimitiveFeature(s, id, id, 0, 0, 0), ...o });
const parts = {
  hanger: hangerProject(),
  plate: defaultProject(),
  shapes: { name: 'mix', variables: [], features: [
    F('cube', 'a', { sx: '30', sy: '30', sz: '10' }),
    F('cylinder', 'b', { sx: '20', sy: '20', sz: '30', pz: '15' }),
    F('sphere', 'c', { sx: '14', sy: '14', sz: '14', pz: '25', op: 'cut' }),
    F('pyramid', 'd', { sides: '5', px: '40', rz: '30' }),
    F('torus', 'e', { px: '-40', tube: '4', rx: '20' }),
  ] },
};

for (const [name, project] of Object.entries(parts)) {
  const app = buildProject(project);
  const { m } = buildManifold(wasm, project);
  ok(m.status() === 'NoError', name + ': manifold status NoError');
  for (const kind of ['as', 'side', 'back']) {
    const r = manifoldToSTL(m, orientMatrix(kind, manifoldBox(m)), 'test');
    const i = inspect(r.buffer);
    ok(i.open === 0 && i.bad === 0, `${name} ${kind}: closed, every edge shared by exactly 2 triangles (open ${i.open}, bad ${i.bad})`);
    ok(Math.abs(i.volume - app.volume) / app.volume < 0.002, `${name} ${kind}: STL volume ${i.volume.toFixed(1)} matches the app ${app.volume.toFixed(1)}`);
    ok(Math.abs(i.zmin) < 1e-3 || kind === 'as', `${name} ${kind}: rests on z = 0`);
  }
  // sizes: the 'as' export is the same size as the model; other orientations only permute the axes
  const as = inspect(manifoldToSTL(m, orientMatrix('as', manifoldBox(m)), 't').buffer);
  const bb = app.bbox.getSize(new THREE.Vector3());
  ok(Math.abs(as.size[0] - bb.x) < 1e-3 && Math.abs(as.size[1] - bb.y) < 1e-3 && Math.abs(as.size[2] - bb.z) < 1e-3,
    `${name} as: STL size ${as.size.map((v) => v.toFixed(3)).join(' x ')} mm equals the model size`);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
