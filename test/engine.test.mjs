// Run with: npm install && npm test
import { buildProject, defaultProject, evalExpr, chamferBoxGeometry, volume, hangerProject } from '../engine.js';

let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fails++; };
const near = (a, b, tol = 0.5) => Math.abs(a - b) < tol;

// Expression sandbox
for (const bad of ['alert(1)', 'a.constructor', '"x"', 'process', '(1).toFixed(2)', 'x[0]', '1;2', '`a`']) {
  let threw = false;
  try { evalExpr(bad, { a: 1 }); } catch { threw = true; }
  ok(threw, 'rejects: ' + bad);
}
ok(evalExpr('2*(a+3)^2', { a: 1 }) === 32, 'math: 2*(a+3)^2 = 32');
ok(evalExpr('sqrt(16)', {}) === 4, 'math functions');
ok(evalExpr('1e3', {}) === 1000, 'scientific notation');

// 64-sided prism volume, which is what the engine builds for a circle
const prism = (d, h) => 0.5 * 64 * (d / 2) ** 2 * Math.sin((2 * Math.PI) / 64) * h;

// Default project: 60 x 30 x 4 plate with two 4 mm holes
const out = buildProject(defaultProject());
const size = out.bbox.max.clone().sub(out.bbox.min);
ok(Object.keys(out.featErrors).length === 0, 'default project builds without errors');
ok(near(size.x, 60, 1e-6) && near(size.y, 30, 1e-6) && near(size.z, 4, 1e-6), 'plate is 60 x 30 x 4');
ok(near(out.volume, 60 * 30 * 4 - 2 * prism(4, 4)), `volume ${out.volume.toFixed(2)} = plate minus two holes`);
ok(out.tools.f3.geoms.length === 1, 'pattern adds one extra copy');

// Parametric change flows through
const p2 = defaultProject();
p2.variables[0].expr = '80';
ok(near(buildProject(p2).volume, 80 * 30 * 4 - 2 * prism(4, 4)), 'plate_w = 80 updates the volume');

// Errors are reported, not thrown
const p3 = defaultProject();
p3.features[1].depth = 'nope';
ok(!!buildProject(p3).featErrors.f2, 'bad expression is reported on its feature');

const p4 = defaultProject();
p4.features.shift();
const o4 = buildProject(p4);
ok(!!o4.featErrors.f2 && !o4.geometry, 'cut with no solid reports an error');

// Front plane: depth runs toward -Y, sketch Y maps to Z
const p5 = { name: 't', variables: [], features: [
  { id: 'f1', type: 'extrude', name: 'a', plane: 'XZ', offset: '0', shape: 'rect', cx: '0', cy: '5', w: '10', h: '10', d: '1', depth: '20', direction: 'up', op: 'add' },
] };
const o5 = buildProject(p5);
ok(near(o5.bbox.min.y, -20, 1e-6) && near(o5.bbox.max.y, 0, 1e-6) && near(o5.bbox.min.z, 0, 1e-6) && near(o5.bbox.max.z, 10, 1e-6), 'Front plane orientation');

// Union
const p6 = { name: 't', variables: [], features: [
  { id: 'f1', type: 'extrude', name: 'a', plane: 'XY', offset: '0', shape: 'rect', cx: '0', cy: '0', w: '10', h: '10', d: '1', depth: '10', direction: 'up', op: 'add' },
  { id: 'f2', type: 'extrude', name: 'b', plane: 'XY', offset: '10', shape: 'circle', cx: '0', cy: '0', w: '1', h: '1', d: '6', depth: '10', direction: 'up', op: 'add' },
] };
ok(near(buildProject(p6).volume, 1000 + prism(6, 10)), 'stacked add features union');


// Chamfered box: compare the hull's volume with a grid integration of its defining inequalities
{
  const w = 20, h = 10, d = 6, c = 1, hx = w / 2, hy = h / 2, hz = d / 2, st = 0.1;
  let n = 0;
  for (let x = -hx + st / 2; x < hx; x += st) for (let y = -hy + st / 2; y < hy; y += st) for (let z = -hz + st / 2; z < hz; z += st) {
    const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
    if (ax + ay <= hx + hy - c && ay + az <= hy + hz - c && ax + az <= hx + hz - c && ax + ay + az <= hx + hy + hz - 2 * c) n++;
  }
  const exact = n * st ** 3;
  const got = volume(chamferBoxGeometry(w, h, d, c));
  ok(Math.abs(got - exact) / exact < 0.01, `chamfered box volume ${got.toFixed(1)} vs integrated ${exact.toFixed(1)}`);
  ok(got < w * h * d, 'chamfer removes material');
}

// Chamfer on a rectangle extrude, and chamfer errors
{
  const mk = (ch) => ({ name: 't', variables: [], features: [
    { id: 'f1', type: 'extrude', name: 'a', plane: 'XY', offset: '0', shape: 'rect', cx: '0', cy: '0', w: '20', h: '10', d: '1', depth: '6', direction: 'mid', op: 'add', chamfer: ch },
  ] });
  const sharp = buildProject(mk('')).volume, cham = buildProject(mk('1')).volume;
  ok(Math.abs(sharp - 1200) < 0.01 && cham < sharp, `extrude chamfer: ${cham.toFixed(1)} < ${sharp.toFixed(1)}`);
  ok(!!buildProject(mk('3')).featErrors.f1, 'chamfer >= half the smallest side is an error');
}

// Hanger: plate flush with the outer faces of the cups
{
  const p = hangerProject();
  const o = buildProject(p);
  const s = o.scope;
  const half = s.tongue_cx + s.tongue_w / 2;
  ok(Object.keys(o.featErrors).length + Object.keys(o.varErrors).length === 0, 'hanger builds without errors');
  ok(near(o.bbox.max.x, half, 1e-4) && near(o.bbox.min.x, -half, 1e-4), `plate edge flush with cups: x = +/-${half.toFixed(2)}`);
  ok(near(s.plate_w, 2 * half, 1e-6), 'plate_w equals the cups outer width');
  const p0 = hangerProject(); p0.variables.find((v) => v.name === 'plate_chamfer').expr = '0';
  const o0 = buildProject(p0);
  console.log(`  hanger volume: sharp ${o0.volume.toFixed(1)}  chamfered ${o.volume.toFixed(1)}  removed ${(o0.volume - o.volume).toFixed(1)} mm3`);
  ok(o.volume < o0.volume && o0.volume - o.volume > 100, 'plate chamfer removes material from the hanger');
}

// Cylinder with chamfered end edges (revolved profile) vs analytic volume
{
  const d = 20, depth = 8, c = 1.5, r = d / 2;
  const mk = (ch) => ({ name: 't', variables: [], features: [
    { id: 'f1', type: 'extrude', name: 'a', plane: 'XY', offset: '0', shape: 'circle', cx: '0', cy: '0', w: '1', h: '1', d: String(d), depth: String(depth), direction: 'mid', op: 'add', chamfer: ch },
  ] });
  const sharp = buildProject(mk('')).volume, cham = buildProject(mk(String(c))).volume;
  const poly = 0.5 * 64 * Math.sin((2 * Math.PI) / 64) / Math.PI;      // 64-gon area / circle area
  const exact = poly * (Math.PI * r * r * depth - 2 * 2 * Math.PI * (c * c / 2) * (r - c / 3));
  ok(Math.abs(cham - exact) / exact < 0.01, `circle end chamfer volume ${cham.toFixed(1)} vs analytic ${exact.toFixed(1)}`);
  ok(cham < sharp, 'circle chamfer removes material');
  ok(!!buildProject(mk('5')).featErrors.f1, 'circle chamfer too large is an error');
}

// Rotation of a sketch shape: volume unchanged, footprint grows to the diagonal at 45 degrees
{
  const mk = (a) => ({ name: 't', variables: [], features: [
    { id: 'f1', type: 'extrude', name: 'a', plane: 'XY', offset: '0', shape: 'rect', cx: '0', cy: '0', w: '10', h: '10', d: '1', depth: '4', direction: 'mid', op: 'add', angle: a },
  ] });
  const o0 = buildProject(mk('')), o45 = buildProject(mk('45'));
  const w45 = o45.bbox.max.x - o45.bbox.min.x;
  ok(Math.abs(o0.volume - o45.volume) < 0.01 && Math.abs(w45 - 10 * Math.SQRT2) < 1e-3, `45 degree rotation: volume ${o45.volume.toFixed(1)}, width ${w45.toFixed(3)}`);
}

// One-face chamfer ('plus' / 'minus'): only the four edges around one face; volume via the prismatoid formula
{
  const w = 20, h = 12, d = 8, c = 1.5;
  const A1 = w * h, A2 = (w - 2 * c) * (h - 2 * c), Am = (w - c) * (h - c);
  const want = A1 * (d - c) + (c / 6) * (A1 + 4 * Am + A2);
  for (const on of ['plus', 'minus']) {
    const g = chamferBoxGeometry(w, h, d, c, on);
    ok(Math.abs(volume(g) - want) < 1e-2, `one-face chamfer (${on}) volume ${volume(g).toFixed(2)} vs ${want.toFixed(2)}`);
  }
  const all = volume(chamferBoxGeometry(w, h, d, c));
  ok(volume(chamferBoxGeometry(w, h, d, c, 'plus')) > all, 'one-face chamfer keeps more material than all-edges');
}

// Hanger: the wall-side (back) face is the full flat rectangle, no chamfer, minus only the screw hole
{
  const o = buildProject(hangerProject());
  const pos = o.geometry.attributes.position, idx = o.geometry.index;
  let area = 0;
  const P = (k) => [pos.getX(idx ? idx.getX(k) : k), pos.getY(idx ? idx.getX(k) : k), pos.getZ(idx ? idx.getX(k) : k)];
  for (let i = 0; i < (idx ? idx.count : pos.count); i += 3) {
    const a = P(i), b = P(i + 1), c = P(i + 2);
    if (Math.abs(a[1]) < 1e-3 && Math.abs(b[1]) < 1e-3 && Math.abs(c[1]) < 1e-3) {
      area += 0.5 * Math.abs((b[0] - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (b[2] - a[2]));
    }
  }
  const s = o.scope, full = (o.bbox.max.x - o.bbox.min.x) * s.plate_h - Math.PI * (s.hole_d / 2) ** 2;
  ok(Math.abs(area - full) < 1.5, `hanger back face area ${area.toFixed(1)} mm2 = full rectangle minus hole ${full.toFixed(1)}`);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
