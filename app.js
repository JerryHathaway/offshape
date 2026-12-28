import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { buildProject, startProject, PLANES, PRIMITIVES, PRIMITIVE_LABELS, MIN_SIZE, newPrimitiveFeature, ensureShapeFields, evalExpr } from './engine.js';
import { buildManifold, manifoldBox, manifoldToSTL, orientMatrix } from './watertight.js';
import { loadManifold } from './manifold-loader.js';

const $ = (id) => document.getElementById(id);
const STORE = 'offshape.project.v3'; // v3: the cone is the starting part

// ---------- state ----------
let project = loadStored() || startProject();
let selectedId = project.features[0]?.id || null;
let history = [JSON.stringify(project)];
let hi = 0;
let lastOut = null;
let rebuildTimer = null;
let historyTimer = null;
let firstFit = true;

function loadStored() {
  try {
    const p = JSON.parse(localStorage.getItem(STORE));
    return sanitize(p);
  } catch (e) {
    return null;
  }
}

// Treat loaded files as untrusted: keep only known fields as strings.
function sanitize(p) {
  if (!p || typeof p !== 'object' || !Array.isArray(p.features)) return null;
  const str = (v, d = '') => (typeof v === 'string' ? v.slice(0, 200) : typeof v === 'number' ? String(v) : d);
  const out = {
    name: str(p.name, 'Untitled'),
    variables: (Array.isArray(p.variables) ? p.variables : []).slice(0, 100)
      .map((v) => ({ name: str(v?.name), expr: str(v?.expr) })),
    features: [],
  };
  const ids = new Set();
  for (const f of p.features.slice(0, 200)) {
    if (!f || (f.type !== 'extrude' && f.type !== 'pattern' && f.type !== 'primitive')) continue;
    let id = str(f.id).replace(/[^\w-]/g, '') || 'f' + (out.features.length + 1);
    while (ids.has(id)) id += 'x';
    ids.add(id);
    if (f.type === 'extrude') {
      out.features.push({
        id, type: 'extrude', name: str(f.name, 'Extrude'),
        plane: PLANES[f.plane] ? f.plane : 'XY', offset: str(f.offset, '0'),
        shape: f.shape === 'circle' ? 'circle' : 'rect',
        cx: str(f.cx, '0'), cy: str(f.cy, '0'), w: str(f.w, '10'), h: str(f.h, '10'), d: str(f.d, '10'), chamfer: str(f.chamfer, ''), chamferOn: ['plus', 'minus'].includes(f.chamferOn) ? f.chamferOn : 'all', angle: str(f.angle, ''),
        depth: str(f.depth, '10'), direction: ['up', 'down', 'mid'].includes(f.direction) ? f.direction : 'up',
        op: f.op === 'cut' ? 'cut' : 'add', suppressed: !!f.suppressed,
      });
    } else if (f.type === 'primitive') {
      const shape = {
        id, type: 'primitive', name: str(f.name, 'Shape'), shape: PRIMITIVES.includes(f.shape) ? f.shape : 'cube',
        op: f.op === 'cut' ? 'cut' : 'add',
        sx: str(f.sx, '20'), sy: str(f.sy, '20'), sz: str(f.sz, '20'),
        px: str(f.px, '0'), py: str(f.py, '0'), pz: str(f.pz, '10'),
        rx: str(f.rx, '0'), ry: str(f.ry, '0'), rz: str(f.rz, '0'),
        sides: str(f.sides, ''), tube: str(f.tube, ''), suppressed: !!f.suppressed,
      };
      ensureShapeFields(shape);
      out.features.push(shape);
    } else {
      out.features.push({
        id, type: 'pattern', name: str(f.name, 'Pattern'), target: str(f.target),
        count: str(f.count, '2'), dx: str(f.dx, '0'), dy: str(f.dy, '0'), dz: str(f.dz, '0'), suppressed: !!f.suppressed,
      });
    }
  }
  return out;
}

function nextId() {
  let n = 0;
  for (const f of project.features) {
    const m = /^f(\d+)$/.exec(f.id);
    if (m) n = Math.max(n, +m[1]);
  }
  return 'f' + (n + 1);
}

// ---------- viewer ----------
const viewport = $('viewport');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
viewport.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x151a22);
const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 5000);
camera.up.set(0, 0, 1);
camera.position.set(80, -100, 80);

scene.add(new THREE.AmbientLight(0xffffff, 0.55));
const key = new THREE.DirectionalLight(0xffffff, 1.1);
key.position.set(60, -80, 120);
scene.add(key);
const fill = new THREE.DirectionalLight(0xffffff, 0.4);
fill.position.set(-80, 60, -40);
scene.add(fill);

const grid = new THREE.GridHelper(400, 40, 0x445066, 0x2a3140);
grid.rotateX(Math.PI / 2);
scene.add(grid);
scene.add(new THREE.AxesHelper(25)); // X red, Y green, Z blue

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;

let partGroup = new THREE.Group();
let ghostGroup = new THREE.Group();
scene.add(partGroup, ghostGroup);

function resize() {
  const w = viewport.clientWidth;
  const h = viewport.clientHeight;
  renderer.setSize(w, h);
  camera.aspect = w / Math.max(h, 1);
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(viewport);
resize();
(function loop() {
  controls.update();
  renderer.render(scene, camera);
  requestAnimationFrame(loop);
})();

// ---------- print orientation ----------
// Rotates the preview and the STL so the part rests on the bed (z = 0), centred on x/y.
const ORIENT_KEY = 'offshape.orient.v2'; // v2: starts "As designed", so the cone points up
let orientation = localStorage.getItem(ORIENT_KEY) || 'as';
if (!['as', 'side', 'back'].includes(orientation)) orientation = 'as';
$('orient').value = orientation;

function applyOrientation() {
  const m = lastOut?.bbox ? orientMatrix(orientation, lastOut.bbox) : new THREE.Matrix4();
  for (const g of [partGroup, ghostGroup]) {
    g.matrixAutoUpdate = false;
    g.matrix.copy(m);
    g.matrixWorldNeedsUpdate = true;
    g.updateMatrixWorld(true);
  }
}

function printSize() {
  const box = new THREE.Box3();
  partGroup.traverse((o) => { if (o.isMesh) box.expandByObject(o); });
  return box.isEmpty() ? null : box.getSize(new THREE.Vector3());
}

function setView(name) {
  const pb = new THREE.Box3();
  partGroup.traverse((o) => { if (o.isMesh) pb.expandByObject(o); });
  const box = pb.isEmpty() ? lastOut?.bbox : pb;
  const c = box ? box.getCenter(new THREE.Vector3()) : new THREE.Vector3();
  const size = box ? box.getSize(new THREE.Vector3()).length() : 60;
  const dist = Math.max(size, 20) * 1.6;
  const dirs = {
    iso: [1, -1, 0.8], top: [0, -0.001, 1], front: [0, -1, 0], right: [1, 0, 0], fit: null,
  };
  let d = dirs[name];
  if (!d) d = camera.position.clone().sub(controls.target).normalize().toArray();
  const v = new THREE.Vector3(...d).normalize().multiplyScalar(dist);
  controls.target.copy(c);
  camera.position.copy(c).add(v);
  camera.near = Math.max(dist / 1000, 0.01);
  camera.far = dist * 50;
  camera.updateProjectionMatrix();
  controls.update();
}


// Small hook so views can be set from outside (used to inspect details in tests).
window.offshapeSetCamera = (pos, target) => {
  camera.position.set(...pos);
  controls.target.set(...target);
  camera.near = 0.05;
  camera.updateProjectionMatrix();
  controls.update();
};

function disposeGroup(g) {
  g.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) o.material.dispose();
  });
  g.clear();
}

function showResult(out) {
  disposeGroup(partGroup);
  if (out.geometry) {
    const mesh = new THREE.Mesh(
      out.geometry.clone(),
      new THREE.MeshStandardMaterial({ color: 0x9aa7b8, metalness: 0.1, roughness: 0.6 }),
    );
    mesh.name = 'part';
    partGroup.add(mesh);
  }
  showGhost();
}

function showGhost() {
  disposeGroup(ghostGroup);
  const sel = project.features.find((x) => x.id === selectedId);
  if (tab === 'primitives' && sel && sel.type !== 'primitive') return;
  const t = lastOut?.tools?.[selectedId];
  if (!t) return;
  for (const g of t.geoms) {
    ghostGroup.add(new THREE.Mesh(g.clone(), new THREE.MeshBasicMaterial({
      color: t.op === 'cut' ? 0xff5d5d : 0xffa028, wireframe: true, transparent: true, opacity: 0.35,
    })));
  }
}

// ---------- rebuild ----------
function rebuild() {
  let out;
  try {
    out = buildProject(project);
  } catch (e) {
    $('status').innerHTML = '';
    const s = document.createElement('span');
    s.className = 'err';
    s.textContent = 'Build failed: ' + e.message;
    $('status').appendChild(s);
    return;
  }
  lastOut = out;
  showResult(out);
  applyOrientation();
  if (firstFit && out.bbox) { setView('iso'); firstFit = false; }

  // variable values / errors
  document.querySelectorAll('.var-row').forEach((row) => {
    const i = +row.dataset.i;
    const val = row.querySelector('.val');
    const name = project.variables[i]?.name;
    const err = out.varErrors[i];
    val.classList.toggle('err', !!err);
    val.textContent = err ? 'error' : `${fmt(out.scope[name])} ${unit}`;
    val.title = err || '';
    row.querySelector('.expr').classList.toggle('bad', !!err);
  });
  // feature dots + panel error
  document.querySelectorAll('#features li[data-id], #shapes li[data-id]').forEach((li) => {
    li.querySelector('.dot').classList.toggle('err', !!out.featErrors[li.dataset.id]);
    li.querySelector('.dot').title = out.featErrors[li.dataset.id] || 'ok';
  });
  const pe = $('params').querySelector('.errmsg');
  if (pe) pe.textContent = out.featErrors[selectedId] || '';

  const st = $('status');
  st.textContent = '';
  if (out.bbox) {
    const s = out.bbox.getSize(new THREE.Vector3());
    st.textContent = `${fmt(s.x)} × ${fmt(s.y)} × ${fmt(s.z)} ${unit}   |   volume ${fmtVolume(out.volume)}`;
    const ps = orientation !== 'as' ? printSize() : null;
    if (ps) st.textContent += `   |   print footprint ${fmt(ps.x)} × ${fmt(ps.y)} ${unit}, height ${fmt(ps.z)} ${unit}`;
  } else {
    st.textContent = 'No solid yet. The first feature must be an Extrude or a shape, set to Add.';
  }
  const ne = Object.keys(out.featErrors).length + Object.keys(out.varErrors).length;
  if (ne) {
    const s = document.createElement('span');
    s.className = 'err';
    s.textContent = `   |   ${ne} error${ne > 1 ? 's' : ''}`;
    st.appendChild(s);
  }
}

// ---------- units ----------
// The model is always millimetres. The unit only changes what is shown and how plain numbers
// are read. Formulas are read as typed (mm), so 2*x stays 2*x. Write 0.25in or 6mm to be explicit.
const UNIT_KEY = 'offshape.unit';
const MM_PER_IN = 25.4;
let unit = localStorage.getItem(UNIT_KEY) === 'in' ? 'in' : 'mm';
const LENGTH_KEYS = new Set(['offset', 'cx', 'cy', 'd', 'w', 'h', 'chamfer', 'depth', 'dx', 'dy', 'dz']);
const isPlainNumber = (s) => /^\s*-?(\d+\.?\d*|\.\d+)\s*$/.test(s);
const roundTo = (n, d) => Math.round(n * 10 ** d) / 10 ** d;

function fmt(n) { // a length in mm, shown in the current unit
  if (typeof n !== 'number') return '';
  return String(unit === 'in' ? roundTo(n / MM_PER_IN, 4) : roundTo(n, 3));
}
function fmtVolume(mm3) {
  return unit === 'in' ? `${(mm3 / (MM_PER_IN ** 3)).toFixed(3)} in³` : `${(mm3 / 1000).toFixed(2)} cm³`;
}
function exprToShown(expr) { // stored text (mm) -> text in the box
  if (unit === 'mm' || !isPlainNumber(expr)) return expr;
  return String(roundTo(parseFloat(expr) / MM_PER_IN, 4));
}
function exprFromTyped(text) { // text in the box -> stored text (mm)
  if (unit === 'mm' || !isPlainNumber(text)) return text;
  return String(roundTo(parseFloat(text) * MM_PER_IN, 4));
}

function commit() {
  try { localStorage.setItem(STORE, JSON.stringify(project)); } catch (e) { /* ignore */ }
  clearTimeout(rebuildTimer);
  rebuildTimer = setTimeout(rebuild, 150);
  clearTimeout(historyTimer);
  historyTimer = setTimeout(pushHistory, 500);
}

function pushHistory() {
  const j = JSON.stringify(project);
  if (j === history[hi]) return;
  history = history.slice(0, hi + 1);
  history.push(j);
  if (history.length > 100) history.shift();
  hi = history.length - 1;
}

function restore(j) {
  project = JSON.parse(j);
  if (!project.features.find((f) => f.id === selectedId)) selectedId = project.features[0]?.id || null;
  renderAll();
  try { localStorage.setItem(STORE, j); } catch (e) { /* ignore */ }
  rebuild();
}

function undo() { pushHistory(); if (hi > 0) { hi--; restore(history[hi]); } }
function redo() { if (hi < history.length - 1) { hi++; restore(history[hi]); } }

// ---------- UI ----------
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  Object.assign(e, props);
  kids.forEach((k) => e.append(k));
  return e;
}

function renderVars() {
  const box = $('vars');
  box.textContent = '';
  project.variables.forEach((v, i) => {
    const name = el('input', { type: 'text', value: v.name, spellcheck: false, placeholder: 'name' });
    const expr = el('input', { type: 'text', value: exprToShown(v.expr), spellcheck: false, placeholder: 'value or expression', className: 'expr' });
    name.oninput = () => { v.name = name.value; commit(); };
    expr.oninput = () => { v.expr = exprFromTyped(expr.value); commit(); };
    const del = el('button', { textContent: '✕', className: 'small', title: 'Delete variable' });
    del.onclick = () => { project.variables.splice(i, 1); renderVars(); commit(); };
    const row = el('div', { className: 'var-row' }, name, expr, el('span', { className: 'val' }), del);
    row.dataset.i = i;
    const wrap = el('div', { className: 'var' }, row);
    // Plain-number variables get a slider. Formulas (e.g. tyre_w + 2*clear) stay typed.
    if (/^-?\d+(\.\d+)?$/.test(v.expr.trim())) {
      const inch = unit === 'in';
      const val = inch ? roundTo(parseFloat(v.expr) / MM_PER_IN, 4) : parseFloat(v.expr);
      const max = inch ? Math.max(0.5, Math.ceil((Math.abs(val) * 3) / 0.25) * 0.25) : Math.max(10, Math.ceil((Math.abs(val) * 3) / 5) * 5);
      const slider = el('input', {
        type: 'range', className: 'slider', min: val < 0 ? -max : 0, max,
        step: inch ? (Math.abs(val) < 1 ? 0.005 : 0.05) : (Math.abs(val) < 20 ? 0.1 : 1),
        value: val, title: 'Drag to change ' + v.name,
      });
      slider.oninput = () => {
        v.expr = exprFromTyped(String(parseFloat(slider.value)));
        expr.value = exprToShown(v.expr);
        commit();
      };
      wrap.append(slider);
    }
    // After typing a value, rebuild the row so the slider range follows it.
    expr.onchange = () => renderVars();
    name.onchange = () => renderVars();
    box.append(wrap);
  });
}

function renderFeatures() {
  const ol = $('features');
  ol.textContent = '';
  project.features.forEach((f, i) => {
    const li = el('li', { className: (f.id === selectedId ? 'sel ' : '') + (f.suppressed ? 'suppressed' : '') });
    li.dataset.id = f.id;
    const eye = el('button', { textContent: f.suppressed ? '○' : '●', className: 'small', title: 'Suppress / unsuppress' });
    eye.onclick = (ev) => { ev.stopPropagation(); f.suppressed = !f.suppressed; renderFeatures(); commit(); };
    const up = el('button', { textContent: '▲', className: 'small', title: 'Move up' });
    up.onclick = (ev) => { ev.stopPropagation(); if (i > 0) { [project.features[i - 1], project.features[i]] = [project.features[i], project.features[i - 1]]; renderFeatures(); commit(); } };
    const dn = el('button', { textContent: '▼', className: 'small', title: 'Move down' });
    dn.onclick = (ev) => { ev.stopPropagation(); if (i < project.features.length - 1) { [project.features[i + 1], project.features[i]] = [project.features[i], project.features[i + 1]]; renderFeatures(); commit(); } };
    const del = el('button', { textContent: '✕', className: 'small', title: 'Delete feature' });
    del.onclick = (ev) => {
      ev.stopPropagation();
      project.features.splice(i, 1);
      if (selectedId === f.id) selectedId = project.features[Math.max(0, i - 1)]?.id || null;
      renderAll(); commit();
    };
    const tag = f.type === 'extrude' ? (f.op === 'cut' ? 'cut' : 'add')
      : f.type === 'primitive' ? (PRIMITIVE_LABELS[f.shape] || 'shape').toLowerCase() + (f.op === 'cut' ? ' cut' : '') : 'pattern';
    li.append(el('span', { className: 'dot' }), el('span', { className: 'name', textContent: f.name }),
      el('span', { className: 'tag', textContent: tag }), eye, up, dn, del);
    li.onclick = () => { selectedId = f.id; renderFeatures(); renderShapes(); renderParams(); showGhost(); };
    ol.append(li);
  });
}

function field(label, f, key, kind = 'text', options = null) {
  let input;
  let lenWrap = null;
  if (kind === 'select') {
    input = el('select');
    options.forEach(([val, text]) => input.append(el('option', { value: val, textContent: text })));
    input.value = f[key];
  } else {
    const isLen = LENGTH_KEYS.has(key);
    input = el('input', { type: 'text', value: isLen ? exprToShown(f[key] ?? '') : (f[key] ?? ''), spellcheck: false });
    if (isLen || key === 'angle') {
      input.style.paddingRight = '30px';
      lenWrap = el('div', { className: 'unitwrap' }, input, el('span', { className: 'u', textContent: isLen ? unit : 'deg' }));
    }
  }
  const evt = kind === 'select' ? 'onchange' : 'oninput';
  input[evt] = () => {
    f[key] = LENGTH_KEYS.has(key) && kind !== 'select' ? exprFromTyped(input.value) : input.value;
    if (key === 'name') { renderFeatures(); renderShapes(); }
    if (key === 'shape') { if (f.type === 'primitive') ensureShapeFields(f); renderParams(); renderFeatures(); renderShapes(); }
    if (key === 'op') { renderFeatures(); renderShapes(); }
    commit();
  };
  const row = el('div', { className: 'field' }, el('label', { textContent: label }), lenWrap || input);
  return row;
}

function renderParams() {
  const box = $('params');
  box.textContent = '';
  let f = project.features.find((x) => x.id === selectedId);
  if (tab === 'primitives' && f && f.type !== 'primitive') f = null; // the Primitives tab edits shapes only
  if (!f) {
    box.append(el('div', { className: 'hint', textContent: tab === 'primitives' ? 'Add a shape above, or select one in the list.' : 'Add a feature to begin.' }));
    return;
  }
  box.append(el('div', { className: 'errmsg' }));
  if (f.type === 'primitive') {
    renderShapeParams(f, box);
    if (lastOut) box.querySelector('.errmsg').textContent = lastOut.featErrors[f.id] || '';
    return;
  }
  box.append(field('Name', f, 'name'));
  if (f.type === 'extrude') {
    box.append(field('Plane', f, 'plane', 'select', Object.entries(PLANES).map(([k, p]) => [k, p.label])));
    box.append(field('Plane offset', f, 'offset'));
    box.append(field('Shape', f, 'shape', 'select', [['rect', 'Rectangle'], ['circle', 'Circle']]));
    box.append(field('Center X', f, 'cx'));
    box.append(field('Center Y', f, 'cy'));
    if (f.shape === 'circle') {
      box.append(field('Diameter', f, 'd'));
      box.append(field('End chamfer', f, 'chamfer')); // both circular end edges; blank = sharp
    } else {
      box.append(field('Width', f, 'w'));
      box.append(field('Height', f, 'h'));
      box.append(field('Chamfer', f, 'chamfer')); // blank = sharp
      box.append(field('Chamfer edges', f, 'chamferOn', 'select', [
        ['all', 'All edges'], ['plus', 'Only the +normal face'], ['minus', 'Only the -normal face']]));
    }
    box.append(field('Rotation (deg)', f, 'angle')); // turns the shape about its centre; blank = 0
    box.append(field('Depth', f, 'depth'));
    box.append(field('Direction', f, 'direction', 'select', [['up', 'Along normal'], ['down', 'Against normal'], ['mid', 'Symmetric']]));
    box.append(field('Operation', f, 'op', 'select', [['add', 'Add'], ['cut', 'Cut']]));
    box.append(el('div', {
      className: 'hint',
      textContent: 'Values accept numbers, variables and expressions, e.g. plate_w/2 - 6. Plain numbers are in ' + unit + '. Inside a formula, numbers are mm unless you write 0.25in. For a cut, make it deeper than the part so no faces coincide.',
    }));
  } else {
    const idx = project.features.indexOf(f);
    const targets = project.features.slice(0, idx).filter((x) => x.type === 'extrude' || x.type === 'primitive').map((x) => [x.id, x.name]);
    if (!targets.find(([id]) => id === f.target) && targets.length) f.target = targets[targets.length - 1][0];
    box.append(field('Repeat', f, 'target', 'select', targets));
    box.append(field('Count', f, 'count'));
    box.append(field('Spacing X', f, 'dx'));
    box.append(field('Spacing Y', f, 'dy'));
    box.append(field('Spacing Z', f, 'dz'));
    box.append(el('div', { className: 'hint', textContent: 'Count includes the original. Spacing is in world coordinates, ' + unit + '.' }));
  }
  if (lastOut) box.querySelector('.errmsg').textContent = lastOut.featErrors[f.id] || '';
}

// ---------- primitives tab ----------
// Shapes are features of the same part, so Undo, Save, Open and Export STL work as they do on the
// Parametric tab. This tab only changes how they are added and edited.
const TAB_KEY = 'offshape.tab';
const SCALE_KEY = 'offshape.sliderscale';
const SNAP_KEY = 'offshape.snap15';
let tab = localStorage.getItem(TAB_KEY) === 'parametric' ? 'parametric' : 'primitives'; // starts on Primitives
let sliderScale = [0.1, 1, 10].includes(+localStorage.getItem(SCALE_KEY)) ? +localStorage.getItem(SCALE_KEY) : 1;
let snap15 = localStorage.getItem(SNAP_KEY) !== '0';
const saveUi = (k, v) => { try { localStorage.setItem(k, String(v)); } catch (e) { /* ignore */ } };
const isShape = (f) => f.type === 'primitive';

// Slider ranges, in mm at 1x. Sizes never go below MIN_SIZE. The 0.1x / 1x / 10x buttons scale the
// ranges and steps of every length slider, like the scale buttons in Scoop Koan.
const SLIDER_DEFS = {
  sx: { kind: 'len', min: MIN_SIZE, max: 100 }, sy: { kind: 'len', min: MIN_SIZE, max: 100 }, sz: { kind: 'len', min: MIN_SIZE, max: 100 },
  tube: { kind: 'len', min: MIN_SIZE, max: 50 },
  px: { kind: 'len', min: -100, max: 100 }, py: { kind: 'len', min: -100, max: 100 }, pz: { kind: 'len', min: -100, max: 100 },
  rx: { kind: 'deg', min: -180, max: 180 }, ry: { kind: 'deg', min: -180, max: 180 }, rz: { kind: 'deg', min: -180, max: 180 },
  sides: { kind: 'int', min: 3, max: 12 },
};

function syncRefs(refs, keys) {
  keys.forEach((key) => {
    const r = refs[key];
    if (!r) return;
    r.input.value = r.isLen ? exprToShown(r.f[key]) : r.f[key];
    if (r.slider && isPlainNumber(String(r.f[key]))) r.slider.value = r.toDisp(parseFloat(r.f[key]));
  });
}

function sliderField(label, f, key, refs) {
  const d = SLIDER_DEFS[key];
  const isLen = d.kind === 'len';
  const inch = unit === 'in';
  const k = isLen ? sliderScale : 1;
  const toDisp = (v) => (isLen && inch ? roundTo(v / MM_PER_IN, 4) : v);
  const input = el('input', { type: 'text', value: isLen ? exprToShown(f[key] ?? '') : (f[key] ?? ''), spellcheck: false });
  input.style.paddingRight = '30px';
  const tag = isLen ? unit : d.kind === 'deg' ? 'deg' : '';
  const row = el('div', { className: 'field' }, el('label', { textContent: label }),
    el('div', { className: 'unitwrap' }, input, el('span', { className: 'u', textContent: tag })));
  const box = el('div', { className: 'sfield' }, row);
  let slider = null;
  if (isPlainNumber(String(f[key] ?? ''))) {
    const cur = parseFloat(f[key]);
    const reach = Math.ceil(Math.abs(cur));
    const hi = Math.max(d.max * (isLen ? k : 1), reach); // the slider always reaches the current value
    const lo = d.min < 0 ? -hi : d.min; // positions and rotations are symmetric; sizes keep a fixed minimum
    const step = isLen ? (inch ? 0.005 : 0.1) * k : d.kind === 'deg' ? (snap15 ? 15 : 1) : 1;
    slider = el('input', {
      type: 'range', className: 'slider', min: toDisp(lo), max: toDisp(hi), step,
      value: toDisp(cur), title: 'Drag to change ' + label,
    });
    slider.oninput = () => {
      const v = roundTo(parseFloat(slider.value), 4);
      f[key] = isLen ? exprFromTyped(String(v)) : String(v);
      input.value = isLen ? exprToShown(f[key]) : f[key];
      commit();
    };
    box.append(slider);
  }
  input.oninput = () => {
    f[key] = isLen ? exprFromTyped(input.value) : input.value;
    if (slider && isPlainNumber(input.value)) slider.value = toDisp(parseFloat(f[key]));
    commit();
  };
  input.onchange = () => renderParams(); // rebuild the row so the slider range follows the number
  refs[key] = { f, input, slider, isLen, toDisp };
  return box;
}

function subHead(text) {
  return el('div', { className: 'subhead', textContent: text });
}

function renderShapeParams(f, box) {
  ensureShapeFields(f);
  const refs = {};
  box.append(field('Name', f, 'name'));
  box.append(field('Shape', f, 'shape', 'select', PRIMITIVES.map((k) => [k, PRIMITIVE_LABELS[k]])));
  box.append(field('Operation', f, 'op', 'select', [['add', 'Add'], ['cut', 'Cut']]));

  // 0.1x / 1x / 10x: scales the range and step of every length slider
  const sc = el('div', { className: 'scalebtns' }, el('span', { textContent: 'Slider range' }));
  [0.1, 1, 10].forEach((v) => {
    const b = el('button', { textContent: v + 'x', className: v === sliderScale ? 'on' : '', title: 'Length sliders cover ' + v + 'x the usual range' });
    b.onclick = () => { sliderScale = v; saveUi(SCALE_KEY, v); renderParams(); };
    sc.append(b);
  });
  box.append(sc);

  box.append(subHead('Size'));
  box.append(sliderField('Width (X)', f, 'sx', refs));
  box.append(sliderField('Depth (Y)', f, 'sy', refs));
  box.append(sliderField('Height (Z)', f, 'sz', refs));
  if (f.shape === 'pyramid') box.append(sliderField('Sides', f, 'sides', refs));
  if (f.shape === 'torus') box.append(sliderField('Tube width', f, 'tube', refs));

  // Scale: multiplies the sizes by a percentage, keeping the centre fixed
  const sizeKeys = ['sx', 'sy', 'sz'].concat(f.shape === 'torus' ? ['tube'] : []);
  let base = null;
  const applyScale = (pct, done) => {
    if (!base) {
      base = {};
      try { sizeKeys.forEach((kk) => { base[kk] = evalExpr(f[kk], lastOut?.scope || {}); }); } catch (e) { base = null; return null; }
    }
    const lowest = Math.min(...sizeKeys.map((kk) => base[kk]));
    const p = Math.min(1000, Math.max(10, Math.ceil((MIN_SIZE / lowest) * 100), pct));
    sizeKeys.forEach((kk) => { f[kk] = String(roundTo(base[kk] * (p / 100), 4)); });
    syncRefs(refs, sizeKeys);
    commit();
    if (done) base = null;
    return p;
  };
  const pctBox = el('input', { type: 'text', value: '100', spellcheck: false });
  pctBox.style.paddingRight = '30px';
  const pctSlider = el('input', { type: 'range', className: 'slider', min: 10, max: 400, step: 1, value: 100, title: 'Drag to scale all sizes' });
  pctSlider.oninput = () => { const p = applyScale(+pctSlider.value, false); if (p) pctBox.value = String(p); };
  pctSlider.onchange = () => { applyScale(+pctSlider.value, true); renderParams(); };
  pctBox.onchange = () => {
    const v = parseFloat(pctBox.value);
    if (Number.isFinite(v)) applyScale(v, true);
    renderParams();
  };
  box.append(el('div', { className: 'sfield' },
    el('div', { className: 'field' }, el('label', { textContent: 'Scale' }),
      el('div', { className: 'unitwrap' }, pctBox, el('span', { className: 'u', textContent: '%' }))),
    pctSlider));

  box.append(subHead('Position (center)'));
  box.append(sliderField('X', f, 'px', refs));
  box.append(sliderField('Y', f, 'py', refs));
  box.append(sliderField('Z', f, 'pz', refs));

  box.append(subHead('Rotation'));
  box.append(sliderField('Rotate X', f, 'rx', refs));
  box.append(sliderField('Rotate Y', f, 'ry', refs));
  box.append(sliderField('Rotate Z', f, 'rz', refs));
  const snap = el('input', { type: 'checkbox', checked: snap15 });
  snap.onchange = () => { snap15 = snap.checked; saveUi(SNAP_KEY, snap15 ? 1 : 0); renderParams(); };
  const zero = el('button', { textContent: 'Zero', title: 'Set all three rotations to 0' });
  zero.onclick = () => { f.rx = '0'; f.ry = '0'; f.rz = '0'; renderParams(); commit(); };
  box.append(el('div', { className: 'scalebtns' }, el('label', { className: 'snap' }, snap, ' Snap to 15°'), zero));

  box.append(el('div', {
    className: 'hint',
    textContent: `Smallest size: ${fmt(MIN_SIZE)} ${unit}. Boxes accept numbers, variables and formulas. A cut removes the shape from everything above it in the list.`,
  }));
}

function renderShapes() {
  const ol = $('shapes');
  ol.textContent = '';
  const shapes = project.features.filter(isShape);
  if (!shapes.length) ol.append(el('li', { className: 'empty', textContent: 'No shapes yet.' }));
  shapes.forEach((f) => {
    const li = el('li', { className: (f.id === selectedId ? 'sel ' : '') + (f.suppressed ? 'suppressed' : '') });
    li.dataset.id = f.id;
    const eye = el('button', { textContent: f.suppressed ? '○' : '●', className: 'small', title: 'Hide / show' });
    eye.onclick = (ev) => { ev.stopPropagation(); f.suppressed = !f.suppressed; renderAll(); commit(); };
    const swap = (dir) => (ev) => {
      ev.stopPropagation();
      const i = project.features.indexOf(f);
      let j = i + dir;
      while (j >= 0 && j < project.features.length && !isShape(project.features[j])) j += dir;
      if (j < 0 || j >= project.features.length) return;
      [project.features[i], project.features[j]] = [project.features[j], project.features[i]];
      renderAll(); commit();
    };
    const up = el('button', { textContent: '▲', className: 'small', title: 'Move up (matters for cuts)' });
    up.onclick = swap(-1);
    const dn = el('button', { textContent: '▼', className: 'small', title: 'Move down (matters for cuts)' });
    dn.onclick = swap(1);
    const dup = el('button', { textContent: '⧉', className: 'small', title: 'Duplicate' });
    dup.onclick = (ev) => { ev.stopPropagation(); duplicateShape(f); };
    const del = el('button', { textContent: '✕', className: 'small', title: 'Delete shape' });
    del.onclick = (ev) => {
      ev.stopPropagation();
      project.features.splice(project.features.indexOf(f), 1);
      if (selectedId === f.id) selectedId = project.features.find(isShape)?.id || null;
      renderAll(); commit();
    };
    li.append(el('span', { className: 'dot' }), el('span', { className: 'name', textContent: f.name }),
      el('span', { className: 'tag', textContent: (PRIMITIVE_LABELS[f.shape] || '').toLowerCase() + (f.op === 'cut' ? ' cut' : '') }),
      eye, dup, up, dn, del);
    li.onclick = () => { selectedId = f.id; renderFeatures(); renderShapes(); renderParams(); showGhost(); };
    ol.append(li);
  });
}

function renderPalette() {
  const box = $('palette');
  box.textContent = '';
  PRIMITIVES.forEach((shape) => {
    const b = el('button', { textContent: PRIMITIVE_LABELS[shape], title: 'Add a ' + shape });
    b.onclick = () => addShape(shape);
    box.append(b);
  });
}

// A new shape lands to the right of everything, with its base level with the lowest point.
function addShape(shape) {
  const lb = lastOut?.bbox;
  const cx = lb ? roundTo(lb.max.x + 12, 2) : 0;
  const cy = lb ? roundTo((lb.min.y + lb.max.y) / 2, 2) : 0;
  const bz = lb ? roundTo(lb.min.z, 2) : 0;
  const n = project.features.filter(isShape).length + 1;
  const f = newPrimitiveFeature(shape, nextId(), `${PRIMITIVE_LABELS[shape]} ${n}`, cx, cy, bz);
  project.features.push(f);
  selectedId = f.id;
  renderAll(); commit();
  setTimeout(() => setView('fit'), 300);
}

function duplicateShape(f) {
  const c = JSON.parse(JSON.stringify(f));
  c.id = nextId();
  c.name = f.name + ' copy';
  try {
    const sc = lastOut?.scope || {};
    c.px = String(roundTo(evalExpr(f.px, sc) + evalExpr(f.sx, sc) + 2, 4)); // beside the original
  } catch (e) { /* keep the same spot */ }
  project.features.splice(project.features.indexOf(f) + 1, 0, c);
  selectedId = c.id;
  renderAll(); commit();
}

function setTab(t) {
  tab = t;
  saveUi(TAB_KEY, t);
  document.querySelector('aside').dataset.tab = t;
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('sel', b.dataset.tab === t));
  const sel = project.features.find((x) => x.id === selectedId);
  if (t === 'primitives' && (!sel || sel.type !== 'primitive')) selectedId = project.features.find(isShape)?.id || selectedId;
  renderFeatures(); renderShapes(); renderParams(); showGhost();
}
document.querySelectorAll('.tab').forEach((b) => { b.onclick = () => setTab(b.dataset.tab); });

function renderAll() {
  $('project-name').value = project.name;
  renderVars();
  renderFeatures();
  renderShapes();
  renderParams();
}

// ---------- toolbar ----------
$('project-name').oninput = (e) => { project.name = e.target.value; commit(); };
$('add-var').onclick = () => { project.variables.push({ name: 'var' + (project.variables.length + 1), expr: '10' }); renderVars(); commit(); };
$('add-extrude').onclick = () => {
  const f = {
    id: nextId(), type: 'extrude', name: 'Extrude ' + (project.features.length + 1), plane: 'XY', offset: '0',
    shape: 'rect', cx: '0', cy: '0', w: '20', h: '20', d: '10', depth: '10', direction: 'up', op: 'add',
  };
  project.features.push(f);
  selectedId = f.id;
  renderAll(); commit();
};
$('add-pattern').onclick = () => {
  const ex = [...project.features].reverse().find((x) => x.type === 'extrude');
  if (!ex) return;
  const f = { id: nextId(), type: 'pattern', name: 'Pattern ' + (project.features.length + 1), target: ex.id, count: '3', dx: '20', dy: '0', dz: '0' };
  project.features.push(f);
  selectedId = f.id;
  renderAll(); commit();
};
$('btn-new').onclick = () => {
  if (!confirm('Start a new empty part? Unsaved changes are lost (Undo can bring them back).')) return;
  project = { name: 'Untitled', variables: [], features: [] };
  selectedId = null; firstFit = true;
  renderAll(); commit();
};
// Clear workspace: back to the starting state (one cone, Primitives tab, As designed view).
$('btn-clear').onclick = () => {
  if (!confirm('Clear the workspace? This goes back to the starting cone. Undo brings your work back.')) return;
  pushHistory(); // so Undo can return to what was here
  project = startProject();
  selectedId = project.features[0].id;
  firstFit = true;
  orientation = 'as';
  $('orient').value = 'as';
  try { localStorage.setItem(ORIENT_KEY, 'as'); } catch (err) { /* ignore */ }
  renderAll(); setTab('primitives'); commit();
};
$('btn-undo').onclick = undo;
$('btn-redo').onclick = redo;
document.querySelectorAll('[data-view]').forEach((b) => { b.onclick = () => setView(b.dataset.view); });

function download(blob, name) {
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const safeName = () => (project.name || 'part').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_') || 'part';

$('btn-save').onclick = () => download(new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' }), safeName() + '.offshape.json');
$('btn-open').onclick = () => $('file-open').click();
$('file-open').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const p = sanitize(JSON.parse(await file.text()));
    if (!p) throw new Error('not an Offshape file');
    project = p;
    selectedId = p.features[0]?.id || null;
    firstFit = true;
    renderAll(); commit();
  } catch (err) {
    alert('Could not open file: ' + err.message);
  }
};
function showUnitButton() {
  $('btn-unit').textContent = 'Units: ' + unit;
}
showUnitButton();
$('btn-unit').onclick = () => {
  unit = unit === 'mm' ? 'in' : 'mm';
  try { localStorage.setItem(UNIT_KEY, unit); } catch (err) { /* ignore */ }
  showUnitButton();
  renderAll();
  rebuild();
};
$('orient').onchange = (e) => {
  orientation = e.target.value;
  try { localStorage.setItem(ORIENT_KEY, orientation); } catch (err) { /* ignore */ }
  applyOrientation();
  setView('fit');
  rebuild();
};
// Export rebuilds the part with manifold-3d so the STL is a closed, watertight solid. The preview
// mesh is not (it has open edges where booleans meet), so it is never exported. The file is in
// millimetres, in the print orientation chosen in the top bar.
$('btn-stl').onclick = async () => {
  if (!lastOut?.geometry) { alert('Nothing to export yet.'); return; }
  const btn = $('btn-stl');
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Exporting...';
  try {
    const wasm = await loadManifold();
    const { m } = buildManifold(wasm, project);
    if (m.status() !== 'NoError') throw new Error('the solid is not valid (' + m.status() + ')');
    const r = manifoldToSTL(m, orientMatrix(orientation, manifoldBox(m)), 'Offshape');
    download(new Blob([r.buffer], { type: 'model/stl' }), safeName() + '.stl');
  } catch (e) {
    alert('Could not export a watertight STL: ' + (e.message || e));
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
};

window.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey)) return;
  const tag = document.activeElement?.tagName;
  const k = e.key.toLowerCase();
  if (k === 'z' && !e.shiftKey) { if (tag === 'INPUT') pushHistory(); e.preventDefault(); undo(); }
  else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
});

renderPalette();
renderAll();
setTab(tab);
rebuild();
