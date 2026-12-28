import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';
import { buildProject, hangerProject, PLANES } from './engine.js';

const $ = (id) => document.getElementById(id);
const STORE = 'offshape.project.v2'; // v2: the hanger is the default part

// ---------- state ----------
let project = loadStored() || hangerProject();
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
    if (!f || (f.type !== 'extrude' && f.type !== 'pattern')) continue;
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
const ORIENT_KEY = 'offshape.orient';
let orientation = localStorage.getItem(ORIENT_KEY) || 'side';
if (!['as', 'side', 'back'].includes(orientation)) orientation = 'side';
$('orient').value = orientation;

function orientMatrix(kind, bbox) {
  const R = new THREE.Matrix4();
  if (kind === 'side') R.makeRotationY(-Math.PI / 2); // +X end up
  else if (kind === 'back') R.makeRotationX(-Math.PI / 2); // -Y (cradle side) up, plate back on bed
  else return new THREE.Matrix4();
  const b = bbox.clone().applyMatrix4(R);
  const c = b.getCenter(new THREE.Vector3());
  return new THREE.Matrix4().makeTranslation(-c.x, -c.y, -b.min.z).multiply(R);
}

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
    val.textContent = err ? 'error' : fmt(out.scope[name]);
    val.title = err || '';
    row.querySelector('.expr').classList.toggle('bad', !!err);
  });
  // feature dots + panel error
  document.querySelectorAll('#features li').forEach((li) => {
    li.querySelector('.dot').classList.toggle('err', !!out.featErrors[li.dataset.id]);
    li.querySelector('.dot').title = out.featErrors[li.dataset.id] || 'ok';
  });
  const pe = $('params').querySelector('.errmsg');
  if (pe) pe.textContent = out.featErrors[selectedId] || '';

  const st = $('status');
  st.textContent = '';
  if (out.bbox) {
    const s = out.bbox.getSize(new THREE.Vector3());
    st.textContent = `${fmt(s.x)} × ${fmt(s.y)} × ${fmt(s.z)} mm   |   volume ${(out.volume / 1000).toFixed(2)} cm³`;
    const ps = orientation !== 'as' ? printSize() : null;
    if (ps) st.textContent += `   |   print footprint ${fmt(ps.x)} × ${fmt(ps.y)} mm, height ${fmt(ps.z)} mm`;
  } else {
    st.textContent = 'No solid yet. The first feature must be an Extrude set to Add.';
  }
  const ne = Object.keys(out.featErrors).length + Object.keys(out.varErrors).length;
  if (ne) {
    const s = document.createElement('span');
    s.className = 'err';
    s.textContent = `   |   ${ne} error${ne > 1 ? 's' : ''}`;
    st.appendChild(s);
  }
}

function fmt(n) {
  return typeof n === 'number' ? String(Math.round(n * 1000) / 1000) : '';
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
    const expr = el('input', { type: 'text', value: v.expr, spellcheck: false, placeholder: 'value or expression', className: 'expr' });
    name.oninput = () => { v.name = name.value; commit(); };
    expr.oninput = () => { v.expr = expr.value; commit(); };
    const del = el('button', { textContent: '✕', className: 'small', title: 'Delete variable' });
    del.onclick = () => { project.variables.splice(i, 1); renderVars(); commit(); };
    const row = el('div', { className: 'var-row' }, name, expr, el('span', { className: 'val' }), del);
    row.dataset.i = i;
    const wrap = el('div', { className: 'var' }, row);
    // Plain-number variables get a slider. Formulas (e.g. tyre_w + 2*clear) stay typed.
    if (/^-?\d+(\.\d+)?$/.test(v.expr.trim())) {
      const val = parseFloat(v.expr);
      const max = Math.max(10, Math.ceil((Math.abs(val) * 3) / 5) * 5);
      const slider = el('input', {
        type: 'range', className: 'slider', min: val < 0 ? -max : 0, max,
        step: Math.abs(val) < 20 ? 0.1 : 1, value: val, title: 'Drag to change ' + v.name,
      });
      slider.oninput = () => { v.expr = String(parseFloat(slider.value)); expr.value = v.expr; commit(); };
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
    const tag = f.type === 'extrude' ? (f.op === 'cut' ? 'cut' : 'add') : 'pattern';
    li.append(el('span', { className: 'dot' }), el('span', { className: 'name', textContent: f.name }),
      el('span', { className: 'tag', textContent: tag }), eye, up, dn, del);
    li.onclick = () => { selectedId = f.id; renderFeatures(); renderParams(); showGhost(); };
    ol.append(li);
  });
}

function field(label, f, key, kind = 'text', options = null) {
  let input;
  if (kind === 'select') {
    input = el('select');
    options.forEach(([val, text]) => input.append(el('option', { value: val, textContent: text })));
    input.value = f[key];
  } else {
    input = el('input', { type: 'text', value: f[key] ?? '', spellcheck: false });
  }
  const evt = kind === 'select' ? 'onchange' : 'oninput';
  input[evt] = () => {
    f[key] = input.value;
    if (key === 'name') renderFeatures();
    if (key === 'shape') renderParams();
    if (key === 'op') renderFeatures();
    commit();
  };
  const row = el('div', { className: 'field' }, el('label', { textContent: label }), input);
  return row;
}

function renderParams() {
  const box = $('params');
  box.textContent = '';
  const f = project.features.find((x) => x.id === selectedId);
  if (!f) { box.append(el('div', { className: 'hint', textContent: 'Add a feature to begin.' })); return; }
  box.append(el('div', { className: 'errmsg' }));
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
      textContent: 'Values accept numbers, variables and expressions, e.g. plate_w/2 - 6. For a cut, make it deeper than the part so no faces coincide.',
    }));
  } else {
    const idx = project.features.indexOf(f);
    const targets = project.features.slice(0, idx).filter((x) => x.type === 'extrude').map((x) => [x.id, x.name]);
    if (!targets.find(([id]) => id === f.target) && targets.length) f.target = targets[targets.length - 1][0];
    box.append(field('Repeat', f, 'target', 'select', targets));
    box.append(field('Count', f, 'count'));
    box.append(field('Spacing X', f, 'dx'));
    box.append(field('Spacing Y', f, 'dy'));
    box.append(field('Spacing Z', f, 'dz'));
    box.append(el('div', { className: 'hint', textContent: 'Count includes the original. Spacing is in world coordinates, mm.' }));
  }
  if (lastOut) box.querySelector('.errmsg').textContent = lastOut.featErrors[f.id] || '';
}

function renderAll() {
  $('project-name').value = project.name;
  renderVars();
  renderFeatures();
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
$('orient').onchange = (e) => {
  orientation = e.target.value;
  try { localStorage.setItem(ORIENT_KEY, orientation); } catch (err) { /* ignore */ }
  applyOrientation();
  setView('fit');
  rebuild();
};
$('btn-stl').onclick = () => {
  const mesh = partGroup.getObjectByName('part');
  if (!mesh) { alert('Nothing to export yet.'); return; }
  partGroup.updateMatrixWorld(true); // export uses the oriented (print) position
  const data = new STLExporter().parse(mesh, { binary: true });
  download(new Blob([data], { type: 'model/stl' }), safeName() + '.stl');
};

window.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey)) return;
  const tag = document.activeElement?.tagName;
  const k = e.key.toLowerCase();
  if (k === 'z' && !e.shiftKey) { if (tag === 'INPUT') pushHistory(); e.preventDefault(); undo(); }
  else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
});

renderAll();
rebuild();
