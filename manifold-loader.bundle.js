// Used by build.mjs in place of manifold-loader.js: the wasm is embedded in the page, so the
// built app needs no network. The library starts up on the first Export STL click.
import Module from 'manifold-3d';
import wasmBytes from 'manifold-3d/manifold.wasm';

let pending = null;
export function loadManifold() {
  if (!pending) {
    pending = Module({ wasmBinary: wasmBytes }).then((wasm) => {
      wasm.setup();
      return wasm;
    });
  }
  return pending;
}
