// Offshape geometry engine. No DOM here, so it can be tested in Node.
// Z-up, millimetres. Features rebuild in order: each Extrude adds or cuts a solid,
// each Pattern repeats an earlier Extrude or shape at a spacing. A shape (cube, sphere, cylinder,
// cone, pyramid, torus) is sized, rotated and placed directly.
import * as THREE from 'three';
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';
import { Brush, Evaluator, ADDITION, SUBTRACTION } from 'three-bvh-csg';

const MATH = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos,
  atan: Math.atan, atan2: Math.atan2, sqrt: Math.sqrt, abs: Math.abs,
  min: Math.min, max: Math.max, round: Math.round, floor: Math.floor,
  ceil: Math.ceil, pow: Math.pow, PI: Math.PI,
};
const MATH_NAMES = Object.keys(MATH);

// Sketch planes, Onshape style. u,v = sketch axes, n = extrude direction.
export const PLANES = {
  XY: { label: 'Top (XY)', u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] },
  XZ: { label: 'Front (XZ)', u: [1, 0, 0], v: [0, 0, 1], n: [0, -1, 0] },
  YZ: { label: 'Right (YZ)', u: [0, 1, 0], v: [0, 0, 1], n: [1, 0, 0] },
};

const SEGMENTS = 64;

// Safe expression evaluator: numbers, + - * / % ^, parentheses, variable names
// and a short list of math functions. Anything else is rejected.
export function evalExpr(expr, scope) {
  let s = String(expr ?? '').trim();
  if (s === '') throw new Error('empty value');
  if (s.length > 200) throw new Error('expression too long');
  // Unit suffixes, only directly after a number: 0.25in, 6mm. The engine works in mm.
  s = s.replace(/(?<![\w.])(\d+\.?\d*|\.\d+)\s*(in|mm)(?!\w)/g, (m, n, u) => (u === 'in' ? `(${n}*25.4)` : `(${n})`));
  if (!/^[A-Za-z0-9_\s.+\-*\/%(),^]*$/.test(s)) throw new Error('invalid character');
  if (/\.\s*[A-Za-z_]/.test(s)) throw new Error('invalid use of "."');
  const allowed = new Set([...Object.keys(scope), ...MATH_NAMES]);
  for (const id of s.match(/(?<![\w.])[A-Za-z_]\w*/g) || []) {
    if (!allowed.has(id)) throw new Error(`unknown name "${id}"`);
  }
  const names = [...MATH_NAMES, ...Object.keys(scope)];
  const vals = [...MATH_NAMES.map((k) => MATH[k]), ...Object.keys(scope).map((k) => scope[k])];
  let out;
  try {
    out = new Function(...names, `"use strict"; return (${s.replace(/\^/g, '**')});`)(...vals);
  } catch (e) {
    throw new Error('cannot evaluate');
  }
  if (typeof out !== 'number' || !Number.isFinite(out)) throw new Error('not a number');
  return out;
}

export function computeVariables(vars) {
  const scope = {};
  const errors = {};
  (vars || []).forEach((v, i) => {
    try {
      if (!/^[A-Za-z_]\w*$/.test(v.name || '')) throw new Error('name must be letters, digits, underscore');
      if (MATH_NAMES.includes(v.name) || v.name === 'in' || v.name === 'mm') throw new Error('reserved name');
      if (v.name in scope) throw new Error('duplicate name');
      scope[v.name] = evalExpr(v.expr, scope);
    } catch (e) {
      errors[i] = e.message;
    }
  });
  return { scope, errors };
}

// Box centred on the origin, chamfered by c.
//   on = 'all'   : all 12 edges
//   on = 'plus'  : only the four edges around the +z (plane-normal side) face
//   on = 'minus' : only the four edges around the -z face
// The result is the convex hull of the corner points.
export function chamferBoxGeometry(w, h, d, c, on = 'all') {
  const hx = w / 2, hy = h / 2, hz = d / 2;
  const pts = [];
  if (on === 'plus' || on === 'minus') {
    const k = on === 'plus' ? 1 : -1; // which face gets the chamfer
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
      pts.push(new THREE.Vector3(sx * hx, sy * hy, -k * hz));           // full-size far face
      pts.push(new THREE.Vector3(sx * hx, sy * hy, k * (hz - c)));      // where the chamfer starts
      pts.push(new THREE.Vector3(sx * (hx - c), sy * (hy - c), k * hz)); // shrunk chamfered face
    }
  } else {
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
      pts.push(new THREE.Vector3(sx * hx, sy * (hy - c), sz * (hz - c)));
      pts.push(new THREE.Vector3(sx * (hx - c), sy * hy, sz * (hz - c)));
      pts.push(new THREE.Vector3(sx * (hx - c), sy * (hy - c), sz * hz));
    }
  }
  const g = new ConvexGeometry(pts);
  // the boolean library expects a uv attribute on every brush
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  return g;
}

export function makeToolGeometry(f, scope) {
  const num = (k) => evalExpr(f[k], scope);
  const depth = num('depth');
  if (depth <= 0) throw new Error('depth must be above 0');
  const offset = num('offset');
  const cx = num('cx');
  const cy = num('cy');
  const plane = PLANES[f.plane];
  if (!plane) throw new Error('unknown plane');

  let g;
  if (f.shape === 'circle') {
    const d = num('d');
    if (d <= 0) throw new Error('diameter must be above 0');
    const hasChamfer = f.chamfer !== undefined && String(f.chamfer).trim() !== '';
    const c = hasChamfer ? num('chamfer') : 0;
    if (c < 0) throw new Error('chamfer cannot be negative');
    if (c > 0) {
      // cylinder with both end edges chamfered, built by revolving a profile
      if (c * 2 >= depth || c >= d / 2) throw new Error('chamfer is too large for this cylinder');
      const r = d / 2;
      const prof = [[0, -depth / 2], [r - c, -depth / 2], [r, -depth / 2 + c], [r, depth / 2 - c], [r - c, depth / 2], [0, depth / 2]]
        .map(([x, y]) => new THREE.Vector2(x, y));
      g = new THREE.LatheGeometry(prof, SEGMENTS);
    } else {
      g = new THREE.CylinderGeometry(d / 2, d / 2, depth, SEGMENTS, 1);
    }
    g.rotateX(Math.PI / 2); // cylinder axis Y -> Z
  } else {
    const w = num('w');
    const h = num('h');
    if (w <= 0 || h <= 0) throw new Error('width and height must be above 0');
    const hasChamfer = f.chamfer !== undefined && String(f.chamfer).trim() !== '';
    const c = hasChamfer ? num('chamfer') : 0;
    if (c < 0) throw new Error('chamfer cannot be negative');
    if (c > 0) {
      if (c * 2 >= Math.min(w, h, depth)) throw new Error('chamfer must be less than half the smallest dimension');
      g = chamferBoxGeometry(w, h, depth, c, f.chamferOn === 'plus' || f.chamferOn === 'minus' ? f.chamferOn : 'all');
    } else {
      g = new THREE.BoxGeometry(w, h, depth);
    }
  }
  // optional rotation of the sketch shape about its own centre (degrees, counter-clockwise)
  const hasAngle = f.angle !== undefined && String(f.angle).trim() !== '';
  const angle = hasAngle ? num('angle') : 0;
  if (angle) g.rotateZ((angle * Math.PI) / 180);
  const shift = f.direction === 'down' ? -depth / 2 : f.direction === 'mid' ? 0 : depth / 2;
  g.translate(cx, cy, shift);

  const m = new THREE.Matrix4().makeBasis(
    new THREE.Vector3(...plane.u),
    new THREE.Vector3(...plane.v),
    new THREE.Vector3(...plane.n),
  );
  m.setPosition(new THREE.Vector3(...plane.n).multiplyScalar(offset));
  g.applyMatrix4(m);
  return g;
}

// ---------- primitives ----------
// A primitive is sized by a bounding box (sx, sy, sz), rotated about its own centre by
// (rx, ry, rz) degrees, then centred at (px, py, pz). All in mm.
export const PRIMITIVES = ['cube', 'sphere', 'cylinder', 'cone', 'pyramid', 'torus'];
export const PRIMITIVE_LABELS = { cube: 'Cube', sphere: 'Sphere', cylinder: 'Cylinder', cone: 'Cone', pyramid: 'Pyramid', torus: 'Torus' };
export const MIN_SIZE = 0.5; // mm, the smallest size on any shape (Scoop Koan uses 1/16 in)

function fitBox(g, sx, sy, sz) {
  g.computeBoundingBox();
  const b = g.boundingBox;
  const c = b.getCenter(new THREE.Vector3());
  const s = b.getSize(new THREE.Vector3());
  g.translate(-c.x, -c.y, -c.z);
  g.scale(sx / s.x, sy / s.y, sz / s.z);
}

export function makePrimitiveGeometry(f, scope) {
  const num = (k) => evalExpr(f[k], scope);
  const opt = (k) => (f[k] !== undefined && String(f[k]).trim() !== '' ? num(k) : 0);
  const sx = num('sx'), sy = num('sy'), sz = num('sz');
  if (!(sx >= MIN_SIZE && sy >= MIN_SIZE && sz >= MIN_SIZE)) throw new Error(`every size must be at least ${MIN_SIZE} mm`);
  let g;
  switch (f.shape) {
    case 'cube': g = new THREE.BoxGeometry(1, 1, 1); break;
    case 'sphere': g = new THREE.SphereGeometry(0.5, 48, 32); g.rotateX(Math.PI / 2); break;
    case 'cylinder': g = new THREE.CylinderGeometry(0.5, 0.5, 1, SEGMENTS, 1); g.rotateX(Math.PI / 2); break;
    case 'cone': g = new THREE.ConeGeometry(0.5, 1, SEGMENTS, 1); g.rotateX(Math.PI / 2); break;
    case 'pyramid': {
      const n = Math.round(num('sides'));
      if (!(n >= 3 && n <= 12)) throw new Error('sides must be 3 to 12');
      g = new THREE.ConeGeometry(0.5, 1, n, 1);
      g.rotateY(Math.PI / n); // one face toward -Y (the front)
      g.rotateX(Math.PI / 2);
      g = g.toNonIndexed();
      g.computeVertexNormals(); // flat shading, so the faces stay faces
      break;
    }
    case 'torus': {
      const tube = num('tube');
      const D = Math.min(sx, sy);
      if (!(tube >= MIN_SIZE)) throw new Error(`tube width must be at least ${MIN_SIZE} mm`);
      if (tube > (D - MIN_SIZE) / 2) throw new Error('tube is too wide: the hole would close. Make the torus bigger or the tube thinner');
      g = new THREE.TorusGeometry(D / 2 - tube / 2, tube / 2, 24, SEGMENTS); // lies flat, axis Z
      break;
    }
    default: throw new Error('unknown shape');
  }
  fitBox(g, sx, sy, sz);
  const D2R = Math.PI / 180;
  const rot = new THREE.Euler(opt('rx') * D2R, opt('ry') * D2R, opt('rz') * D2R, 'XYZ');
  g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(rot));
  g.translate(num('px'), num('py'), num('pz'));
  return g;
}

// A new shape at the default size (20 mm each way; a torus is 20 mm across with a 5 mm tube).
// cx, cy is where its centre goes, and its base rests at baseZ.
export function newPrimitiveFeature(shape, id, name, cx = 0, cy = 0, baseZ = 0) {
  const sz = shape === 'torus' ? 5 : 20;
  const f = {
    id, type: 'primitive', name, shape, op: 'add',
    sx: '20', sy: '20', sz: String(sz), px: String(cx), py: String(cy), pz: String(baseZ + sz / 2), rx: '0', ry: '0', rz: '0',
  };
  if (shape === 'pyramid') f.sides = '4';
  if (shape === 'torus') f.tube = '5';
  return f;
}
// Fields a shape needs beyond the common ones. Used when the shape type is changed.
export function ensureShapeFields(f) {
  if (f.shape === 'pyramid' && !f.sides) f.sides = '4';
  if (f.shape === 'torus' && !f.tube) f.tube = '5';
}

const evaluator = new Evaluator();
evaluator.useGroups = false;

function applyOp(result, geom, op) {
  const tool = new Brush(geom.clone());
  tool.updateMatrixWorld(true);
  if (!result) {
    if (op === 'cut') throw new Error('nothing to cut yet: add a solid first');
    return tool;
  }
  return evaluator.evaluate(result, tool, op === 'cut' ? SUBTRACTION : ADDITION);
}

export function volume(geom) {
  const pos = geom.attributes.position;
  const idx = geom.index;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const n = idx ? idx.count : pos.count;
  let v = 0;
  for (let i = 0; i < n; i += 3) {
    a.fromBufferAttribute(pos, idx ? idx.getX(i) : i);
    b.fromBufferAttribute(pos, idx ? idx.getX(i + 1) : i + 1);
    c.fromBufferAttribute(pos, idx ? idx.getX(i + 2) : i + 2);
    v += a.dot(b.cross(c)) / 6;
  }
  return Math.abs(v);
}

// project = { name, variables:[{name,expr}], features:[...] }
export function buildProject(project) {
  const { scope, errors: varErrors } = computeVariables(project.variables);
  const featErrors = {};
  const tools = {}; // featureId -> { op, geoms }
  let result = null;

  for (const f of project.features || []) {
    if (f.suppressed) continue;
    try {
      if (f.type === 'extrude') {
        const g = makeToolGeometry(f, scope);
        tools[f.id] = { op: f.op, geoms: [g] };
        result = applyOp(result, g, f.op);
      } else if (f.type === 'primitive') {
        const g = makePrimitiveGeometry(f, scope);
        tools[f.id] = { op: f.op, geoms: [g] };
        result = applyOp(result, g, f.op);
      } else if (f.type === 'pattern') {
        const base = tools[f.target];
        if (!base) throw new Error('target must be an earlier, working Extrude');
        const count = Math.round(evalExpr(f.count, scope));
        if (count < 1 || count > 100) throw new Error('count must be 1 to 100');
        const dx = evalExpr(f.dx, scope);
        const dy = evalExpr(f.dy, scope);
        const dz = evalExpr(f.dz, scope);
        const geoms = [];
        for (let i = 1; i < count; i++) {
          const g = base.geoms[0].clone().translate(i * dx, i * dy, i * dz);
          geoms.push(g);
          result = applyOp(result, g, base.op);
        }
        tools[f.id] = { op: base.op, geoms };
      } else {
        throw new Error('unknown feature type');
      }
    } catch (e) {
      featErrors[f.id] = e.message || String(e);
    }
  }

  let geometry = null;
  let bbox = null;
  let vol = 0;
  if (result) {
    geometry = result.geometry;
    geometry.computeBoundingBox();
    bbox = geometry.boundingBox.clone();
    vol = volume(geometry);
  }
  return { geometry, bbox, volume: vol, tools, varErrors, featErrors, scope };
}

// What the app opens on, and what Clear workspace goes back to: one cone, point up, in the middle
// of the grid with its base on the floor.
export function startProject() {
  return { name: 'Untitled', variables: [], features: [newPrimitiveFeature('cone', 'f1', 'Cone 1', 0, 0, 0)] };
}

export function defaultProject() {
  return {
    name: 'Mounting plate',
    variables: [
      { name: 'plate_w', expr: '60' },
      { name: 'plate_d', expr: '30' },
      { name: 'plate_t', expr: '4' },
      { name: 'hole_d', expr: '4' },
      { name: 'hole_inset', expr: '6' },
    ],
    features: [
      {
        id: 'f1', type: 'extrude', name: 'Plate', plane: 'XY', offset: '0', shape: 'rect',
        cx: '0', cy: '0', w: 'plate_w', h: 'plate_d', d: '10', depth: 'plate_t', direction: 'up', op: 'add',
      },
      {
        id: 'f2', type: 'extrude', name: 'Screw hole', plane: 'XY', offset: '0', shape: 'circle',
        cx: '-(plate_w/2 - hole_inset)', cy: '0', w: '10', h: '10', d: 'hole_d', depth: 'plate_t*2', direction: 'mid', op: 'cut',
      },
      {
        id: 'f3', type: 'pattern', name: 'Second hole', target: 'f2',
        count: '2', dx: 'plate_w - 2*hole_inset', dy: '0', dz: '0',
      },
    ],
  };
}

// Default part shown when the app first opens: Lego Speed Champions wall hanger.
// track_outer and tyre_w are placeholders until measured on a real car.
export function hangerProject() {
  return {
    "name": "Speed Champions hanger (8-wide, thin arc shells)",
    "variables": [
      {
        "name": "tyre_d",
        "expr": "24"
      },
      {
        "name": "tyre_w",
        "expr": "12"
      },
      {
        "name": "track_outer",
        "expr": "70"
      },
      {
        "name": "clear",
        "expr": "0.6"
      },
      {
        "name": "plate_t",
        "expr": "5"
      },
      {
        "name": "plate_h",
        "expr": "30"
      },
      {
        "name": "plate_chamfer",
        "expr": "1"
      },
      {
        "name": "arc_chamfer",
        "expr": "plate_chamfer"
      },
      {
        "name": "rim_chamfer",
        "expr": "plate_chamfer"
      },
      {
        "name": "shell_t",
        "expr": "1.8"
      },
      {
        "name": "hook_up",
        "expr": "-2"
      },
      {
        "name": "hole_d",
        "expr": "4"
      },
      {
        "name": "cbore_d",
        "expr": "8"
      },
      {
        "name": "cbore_depth",
        "expr": "2"
      },
      {
        "name": "seat_r",
        "expr": "tyre_d/2 + clear"
      },
      {
        "name": "seat_zc",
        "expr": "seat_r + shell_t"
      },
      {
        "name": "tongue_w",
        "expr": "tyre_w + 2*clear"
      },
      {
        "name": "tongue_cx",
        "expr": "(track_outer - tyre_w)/2"
      },
      {
        "name": "plate_w",
        "expr": "2*tongue_cx + tongue_w"
      }
    ],
    "features": [
      {
        "id": "f1",
        "type": "extrude",
        "name": "Cradle floor strip",
        "plane": "YZ",
        "offset": "tongue_cx",
        "shape": "rect",
        "cx": "-(plate_t + (seat_r - 0.9)/2)",
        "cy": "(shell_t + 0.5)/2",
        "w": "seat_r + 1.1",
        "h": "shell_t + 0.5",
        "d": "10",
        "depth": "tongue_w",
        "direction": "mid",
        "op": "add"
      },
      {
        "id": "f2",
        "type": "extrude",
        "name": "Cradle outer arc",
        "plane": "YZ",
        "offset": "tongue_cx",
        "shape": "circle",
        "cx": "-(plate_t + seat_r + 0.1)",
        "cy": "seat_zc",
        "w": "10",
        "h": "10",
        "d": "2*seat_zc",
        "depth": "tongue_w",
        "direction": "mid",
        "op": "add",
        "chamfer": "arc_chamfer"
      },
      {
        "id": "f3",
        "type": "pattern",
        "name": "Second floor strip",
        "target": "f1",
        "count": "2",
        "dx": "-2*tongue_cx",
        "dy": "0",
        "dz": "0"
      },
      {
        "id": "f4",
        "type": "pattern",
        "name": "Second outer arc",
        "target": "f2",
        "count": "2",
        "dx": "-2*tongue_cx",
        "dy": "0",
        "dz": "0"
      },
      {
        "id": "f5",
        "type": "extrude",
        "name": "Wheel arc seat (cut)",
        "plane": "YZ",
        "offset": "tongue_cx",
        "shape": "circle",
        "cx": "-(plate_t + seat_r + 0.1)",
        "cy": "seat_zc",
        "w": "10",
        "h": "10",
        "d": "2*seat_r",
        "depth": "tongue_w + 2",
        "direction": "mid",
        "op": "cut"
      },
      {
        "id": "f6",
        "type": "pattern",
        "name": "Second arc seat",
        "target": "f5",
        "count": "2",
        "dx": "-2*tongue_cx",
        "dy": "0",
        "dz": "0"
      },
      {
        "id": "f7",
        "type": "extrude",
        "name": "Trim front wall height",
        "plane": "YZ",
        "offset": "0",
        "shape": "rect",
        "cx": "-(plate_t/2 + seat_r + shell_t)",
        "cy": "seat_zc + hook_up + seat_zc + 2",
        "w": "plate_t + 2*seat_r + 2*shell_t + 6",
        "h": "2*seat_zc + 4",
        "d": "10",
        "depth": "plate_w + 10",
        "direction": "mid",
        "op": "cut"
      },
      {
        "id": "f11",
        "type": "extrude",
        "name": "Rim chamfer (outer edge)",
        "plane": "YZ",
        "offset": "tongue_cx",
        "shape": "rect",
        "cx": "-(plate_t + seat_r + 0.1) - sqrt((seat_r + shell_t)^2 - hook_up^2)",
        "cy": "seat_zc + hook_up",
        "w": "max(rim_chamfer, 0.001)*sqrt(2)",
        "h": "max(rim_chamfer, 0.001)*sqrt(2)",
        "d": "10",
        "angle": "45",
        "depth": "tongue_w + 2",
        "direction": "mid",
        "op": "cut"
      },
      {
        "id": "f12",
        "type": "pattern",
        "name": "Second rim chamfer",
        "target": "f11",
        "count": "2",
        "dx": "-2*tongue_cx",
        "dy": "0",
        "dz": "0"
      },
      {
        "id": "f8",
        "type": "extrude",
        "name": "Wall plate",
        "plane": "XZ",
        "offset": "0",
        "shape": "rect",
        "cx": "0",
        "cy": "plate_h/2",
        "w": "plate_w",
        "h": "plate_h",
        "d": "10",
        "depth": "plate_t",
        "direction": "up",
        "op": "add",
        "chamfer": "plate_chamfer",
        "chamferOn": "plus"
      },
      {
        "id": "f13",
        "type": "extrude",
        "name": "Corner chamfer (plate side, vertical)",
        "plane": "XY",
        "offset": "-1",
        "shape": "rect",
        "cx": "tongue_cx + tongue_w/2",
        "cy": "-plate_t",
        "w": "max(arc_chamfer, 0.001)*sqrt(2)",
        "h": "max(arc_chamfer, 0.001)*sqrt(2)",
        "d": "10",
        "angle": "45",
        "depth": "plate_h + 2",
        "direction": "up",
        "op": "cut"
      },
      {
        "id": "f14",
        "type": "pattern",
        "name": "Second corner chamfer",
        "target": "f13",
        "count": "2",
        "dx": "-2*(tongue_cx + tongue_w/2)",
        "dy": "0",
        "dz": "0"
      },
      {
        "id": "f15",
        "type": "extrude",
        "name": "Strip end chamfer (outer end)",
        "plane": "XZ",
        "offset": "plate_t",
        "shape": "rect",
        "cx": "tongue_cx + tongue_w/2",
        "cy": "0",
        "w": "max(arc_chamfer, 0.001)*sqrt(2)",
        "h": "max(arc_chamfer, 0.001)*sqrt(2)",
        "d": "10",
        "angle": "45",
        "depth": "seat_r + 0.1",
        "direction": "up",
        "op": "cut"
      },
      {
        "id": "f16",
        "type": "pattern",
        "name": "Second strip end chamfer",
        "target": "f15",
        "count": "2",
        "dx": "-2*(tongue_cx + tongue_w/2)",
        "dy": "0",
        "dz": "0"
      },
      {
        "id": "f17",
        "type": "extrude",
        "name": "Strip end chamfer (inner end)",
        "plane": "XZ",
        "offset": "plate_t",
        "shape": "rect",
        "cx": "tongue_cx - tongue_w/2",
        "cy": "0",
        "w": "max(arc_chamfer, 0.001)*sqrt(2)",
        "h": "max(arc_chamfer, 0.001)*sqrt(2)",
        "d": "10",
        "angle": "45",
        "depth": "seat_r + 0.1",
        "direction": "up",
        "op": "cut"
      },
      {
        "id": "f18",
        "type": "pattern",
        "name": "Second inner strip end chamfer",
        "target": "f17",
        "count": "2",
        "dx": "-2*(tongue_cx - tongue_w/2)",
        "dy": "0",
        "dz": "0"
      },
      {
        "id": "f9",
        "type": "extrude",
        "name": "Center screw hole",
        "plane": "XZ",
        "offset": "0",
        "shape": "circle",
        "cx": "0",
        "cy": "plate_h/2",
        "w": "10",
        "h": "10",
        "d": "hole_d",
        "depth": "plate_t*3",
        "direction": "mid",
        "op": "cut"
      },
      {
        "id": "f10",
        "type": "extrude",
        "name": "Screw head recess",
        "plane": "XZ",
        "offset": "plate_t - cbore_depth",
        "shape": "circle",
        "cx": "0",
        "cy": "plate_h/2",
        "w": "10",
        "h": "10",
        "d": "cbore_d",
        "depth": "cbore_depth + 2",
        "direction": "up",
        "op": "cut"
      }
    ]
  };
}
