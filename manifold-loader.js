// Loads manifold-3d for the watertight export. This is the version for running the source files
// directly (npm start): the library and its wasm come from the CDN named in index.html's import map.
// The built single-file app swaps this module for manifold-loader.bundle.js (see build.mjs).
let pending = null;
export function loadManifold() {
  if (!pending) {
    pending = import('manifold-3d').then(async (mod) => {
      const wasm = await mod.default();
      wasm.setup();
      return wasm;
    });
  }
  return pending;
}
