// Watertight STL export for printing. Uses the same shape definitions as engine.js, but does the
// boolean operations with manifold-3d, which guarantees a closed manifold mesh.
// Usage: node print-export.mjs <project.json | "hanger"> <outDir> [as|side|back ...]
import * as THREE from 'three';
import fs from 'fs';
import Module from 'manifold-3d';
import { computeVariables, evalExpr, makeToolGeometry, hangerProject } from './engine.js';

const wasm = await Module(); wasm.setup();
const { Manifold, Mesh } = wasm;

function toManifold(geom) {
  const g = geom.index ? geom.toNonIndexed() : geom; const pos = g.attributes.position;
  const map = new Map(), verts = [], tris = [];
  const id = (i) => { const q = (x) => Math.round(x * 1e5); const k = q(pos.getX(i)) + ',' + q(pos.getY(i)) + ',' + q(pos.getZ(i)); let v = map.get(k);
    if (v === undefined) { v = verts.length / 3; verts.push(pos.getX(i), pos.getY(i), pos.getZ(i)); map.set(k, v); } return v; };
  for (let i = 0; i < pos.count; i += 3) { const a = id(i), b = id(i + 1), c = id(i + 2); if (a !== b && b !== c && a !== c) tris.push(a, b, c); }
  const mk = (t) => new Manifold(new Mesh({ numProp: 3, vertProperties: new Float32Array(verts), triVerts: new Uint32Array(t) }));
  let m = mk(tris);
  if (m.volume() < 0) { const f = []; for (let i = 0; i < tris.length; i += 3) f.push(tris[i], tris[i + 2], tris[i + 1]); m = mk(f); }
  return m;
}

export function buildManifold(project) {
  const { scope } = computeVariables(project.variables);
  const tools = {}; let result = null;
  const apply = (m, op) => { if (!result) { if (op === 'cut') throw new Error('nothing to cut yet'); result = m; } else result = op === 'cut' ? result.subtract(m) : result.add(m); };
  for (const f of project.features || []) {
    if (f.suppressed) continue;
    if (f.type === 'extrude') { const g = makeToolGeometry(f, scope); tools[f.id] = { op: f.op, g }; apply(toManifold(g), f.op); }
    else if (f.type === 'pattern') {
      const base = tools[f.target]; if (!base) throw new Error('pattern target missing: ' + f.id);
      const count = Math.round(evalExpr(f.count, scope)), dx = evalExpr(f.dx, scope), dy = evalExpr(f.dy, scope), dz = evalExpr(f.dz, scope);
      for (let i = 1; i < count; i++) apply(toManifold(base.g.clone().translate(i * dx, i * dy, i * dz)), base.op);
      tools[f.id] = { op: base.op, g: base.g };
    }
  }
  return { m: result, scope };
}

function orient(kind, bb) {
  const R = new THREE.Matrix4();
  if (kind === 'side') R.makeRotationY(-Math.PI / 2); else if (kind === 'back') R.makeRotationX(-Math.PI / 2);
  const b = bb.clone().applyMatrix4(R), c = b.getCenter(new THREE.Vector3());
  return new THREE.Matrix4().makeTranslation(-c.x, -c.y, -b.min.z).multiply(R);
}

export function writeSTL(m, kind, file) {
  const mesh = m.getMesh(); const vp = mesh.vertProperties, np = mesh.numProp, tv = mesh.triVerts;
  const bb = new THREE.Box3(); for (let i = 0; i < vp.length; i += np) bb.expandByPoint(new THREE.Vector3(vp[i], vp[i + 1], vp[i + 2]));
  const M = orient(kind, bb); const n = tv.length / 3, buf = Buffer.alloc(84 + n * 50); buf.write('Offshape ' + kind, 0); buf.writeUInt32LE(n, 80);
  const P = (i) => new THREE.Vector3(vp[tv[i] * np], vp[tv[i] * np + 1], vp[tv[i] * np + 2]).applyMatrix4(M);
  const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
  for (let t = 0; t < n; t++) { const a = P(3 * t), b = P(3 * t + 1), c = P(3 * t + 2);
    const nm = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).normalize();
    let o = 84 + t * 50; for (const v of [nm, a, b, c]) for (const k of ['x', 'y', 'z']) { buf.writeFloatLE(v[k], o); o += 4; }
    buf.writeUInt16LE(0, o); for (const v of [a, b, c]) ['x', 'y', 'z'].forEach((k, j) => { mn[j] = Math.min(mn[j], v[k]); mx[j] = Math.max(mx[j], v[k]); }); }
  fs.writeFileSync(file, buf);
  return { tris: n, size: mx.map((v, j) => +(v - mn[j]).toFixed(2)), zmin: +mn[2].toFixed(3) };
}

if (process.argv[1] && process.argv[1].endsWith('print-export.mjs')) {
  const [src, outDir, ...kinds] = process.argv.slice(2);
  const project = src === 'hanger' ? hangerProject() : JSON.parse(fs.readFileSync(src, 'utf8'));
  const { m } = buildManifold(project);
  console.log('status', m.status(), ' genus', m.genus(), ' volume', m.volume().toFixed(1), 'mm3');
  fs.mkdirSync(outDir, { recursive: true });
  for (const k of kinds.length ? kinds : ['as']) console.log(k, JSON.stringify(writeSTL(m, k, `${outDir}/hanger-${k}.stl`)));
}
