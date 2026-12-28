// Watertight solids for export. The preview uses three-bvh-csg, which is fast but leaves T-junctions
// (open edges) where booleans meet. For export, the same project is rebuilt with manifold-3d, which
// guarantees a closed, manifold mesh. Used by the app's Export STL button and by print-export.mjs.
// No DOM and no file access here, so it runs in the browser and in Node.
import * as THREE from 'three';
import { computeVariables, evalExpr, makeToolGeometry, makePrimitiveGeometry } from './engine.js';

// Convert a three.js geometry to a Manifold. Vertices are welded on a 1e-5 grid (the boolean meshes
// repeat vertices per face), and degenerate triangles are dropped. Winding is fixed if inside out.
export function toManifold(wasm, geom) {
  const { Manifold, Mesh } = wasm;
  const g = geom.index ? geom.toNonIndexed() : geom;
  const pos = g.attributes.position;
  const map = new Map();
  const verts = [];
  const tris = [];
  const id = (i) => {
    const q = (x) => Math.round(x * 1e5);
    const k = q(pos.getX(i)) + ',' + q(pos.getY(i)) + ',' + q(pos.getZ(i));
    let v = map.get(k);
    if (v === undefined) { v = verts.length / 3; verts.push(pos.getX(i), pos.getY(i), pos.getZ(i)); map.set(k, v); }
    return v;
  };
  for (let i = 0; i < pos.count; i += 3) {
    const a = id(i), b = id(i + 1), c = id(i + 2);
    if (a !== b && b !== c && a !== c) tris.push(a, b, c);
  }
  const mk = (t) => new Manifold(new Mesh({ numProp: 3, vertProperties: new Float32Array(verts), triVerts: new Uint32Array(t) }));
  let m = mk(tris);
  if (m.volume() < 0) {
    const f = [];
    for (let i = 0; i < tris.length; i += 3) f.push(tris[i], tris[i + 2], tris[i + 1]);
    m = mk(f);
  }
  return m;
}

// Same feature rules as engine.buildProject, with manifold booleans.
export function buildManifold(wasm, project) {
  const { scope } = computeVariables(project.variables);
  const tools = {};
  let result = null;
  const apply = (m, op) => {
    if (!result) {
      if (op === 'cut') throw new Error('nothing to cut yet: add a solid first');
      result = m;
    } else result = op === 'cut' ? result.subtract(m) : result.add(m);
  };
  for (const f of project.features || []) {
    if (f.suppressed) continue;
    try {
      if (f.type === 'extrude') {
        const g = makeToolGeometry(f, scope);
        tools[f.id] = { op: f.op, g };
        apply(toManifold(wasm, g), f.op);
      } else if (f.type === 'primitive') {
        const g = makePrimitiveGeometry(f, scope);
        tools[f.id] = { op: f.op, g };
        apply(toManifold(wasm, g), f.op);
      } else if (f.type === 'pattern') {
        const base = tools[f.target];
        if (!base) throw new Error('pattern target missing');
        const count = Math.round(evalExpr(f.count, scope));
        const dx = evalExpr(f.dx, scope), dy = evalExpr(f.dy, scope), dz = evalExpr(f.dz, scope);
        for (let i = 1; i < count; i++) apply(toManifold(wasm, base.g.clone().translate(i * dx, i * dy, i * dz)), base.op);
        tools[f.id] = { op: base.op, g: base.g };
      }
    } catch (e) {
      throw new Error(`${f.name || f.id}: ${e.message || e}`);
    }
  }
  if (!result) throw new Error('nothing to export yet');
  return { m: result, scope };
}

// Print orientation: rotate, then centre in X and Y and rest the lowest point on z = 0.
export function orientMatrix(kind, bbox) {
  const R = new THREE.Matrix4();
  if (kind === 'side') R.makeRotationY(-Math.PI / 2); // +X end up
  else if (kind === 'back') R.makeRotationX(-Math.PI / 2); // -Y (cradle side) up, plate back on bed
  else return new THREE.Matrix4();
  const b = bbox.clone().applyMatrix4(R);
  const c = b.getCenter(new THREE.Vector3());
  return new THREE.Matrix4().makeTranslation(-c.x, -c.y, -b.min.z).multiply(R);
}

// Binary STL (millimetres) of a Manifold, with an optional 4x4 transform applied to every vertex.
export function manifoldToSTL(m, matrix, label = 'Offshape') {
  const mesh = m.getMesh();
  const vp = mesh.vertProperties, np = mesh.numProp, tv = mesh.triVerts;
  const n = tv.length / 3;
  const buf = new ArrayBuffer(84 + n * 50);
  const dv = new DataView(buf);
  for (let i = 0; i < Math.min(label.length, 79); i++) dv.setUint8(i, label.charCodeAt(i) & 0x7f);
  dv.setUint32(80, n, true);
  const M = matrix || new THREE.Matrix4();
  const P = (i) => new THREE.Vector3(vp[tv[i] * np], vp[tv[i] * np + 1], vp[tv[i] * np + 2]).applyMatrix4(M);
  const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
  const ab = new THREE.Vector3(), ac = new THREE.Vector3();
  for (let t = 0; t < n; t++) {
    const a = P(3 * t), b = P(3 * t + 1), c = P(3 * t + 2);
    const nm = ab.subVectors(b, a).cross(ac.subVectors(c, a)).normalize();
    let o = 84 + t * 50;
    for (const v of [nm, a, b, c]) for (const k of ['x', 'y', 'z']) { dv.setFloat32(o, v[k], true); o += 4; }
    dv.setUint16(o, 0, true);
    for (const v of [a, b, c]) ['x', 'y', 'z'].forEach((k, j) => { mn[j] = Math.min(mn[j], v[k]); mx[j] = Math.max(mx[j], v[k]); });
  }
  return { buffer: buf, tris: n, size: mx.map((v, j) => +(v - mn[j]).toFixed(3)), zmin: +mn[2].toFixed(3) };
}

// The bounding box of a Manifold, for orientMatrix.
export function manifoldBox(m) {
  const mesh = m.getMesh();
  const vp = mesh.vertProperties, np = mesh.numProp;
  const bb = new THREE.Box3();
  for (let i = 0; i < vp.length; i += np) bb.expandByPoint(new THREE.Vector3(vp[i], vp[i + 1], vp[i + 2]));
  return bb;
}
