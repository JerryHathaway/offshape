// Watertight STL export from the command line. Same solid as the app's Export STL button
// (see watertight.js), without the browser.
// Usage: node print-export.mjs <project.json | "hanger"> <outDir> [as|side|back ...]
import fs from 'fs';
import Module from 'manifold-3d';
import { hangerProject } from './engine.js';
import { buildManifold, manifoldBox, manifoldToSTL, orientMatrix } from './watertight.js';

export async function loadManifold() {
  const wasm = await Module();
  wasm.setup();
  return wasm;
}

export function writeSTL(m, kind, file) {
  const M = orientMatrix(kind, manifoldBox(m));
  const r = manifoldToSTL(m, M, 'Offshape ' + kind);
  fs.writeFileSync(file, Buffer.from(r.buffer));
  return { tris: r.tris, size: r.size, zmin: r.zmin };
}

if (process.argv[1] && process.argv[1].endsWith('print-export.mjs')) {
  const [src, outDir, ...kinds] = process.argv.slice(2);
  const project = src === 'hanger' ? hangerProject() : JSON.parse(fs.readFileSync(src, 'utf8'));
  const wasm = await loadManifold();
  const { m } = buildManifold(wasm, project);
  console.log('status', m.status(), ' genus', m.genus(), ' volume', m.volume().toFixed(1), 'mm3');
  fs.mkdirSync(outDir, { recursive: true });
  for (const k of kinds.length ? kinds : ['as']) console.log(k, JSON.stringify(writeSTL(m, k, `${outDir}/hanger-${k}.stl`)));
}
