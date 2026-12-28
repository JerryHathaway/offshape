# Third-party licenses

Offshape bundles or uses these open-source packages. Full license texts are in `licenses/`.

| Package | Version | License | Where it is used |
|---|---|---|---|
| [three](https://github.com/mrdoob/three.js) | 0.160.0 | MIT | Bundled into the app (3D view, geometry) |
| [three-bvh-csg](https://github.com/gkjohnson/three-bvh-csg) | 0.0.16 | MIT | Bundled into the app (boolean operations) |
| [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) | 0.7.0 | MIT | Bundled into the app (used by three-bvh-csg) |
| [manifold-3d](https://github.com/elalish/manifold) | 4.0.0 | Apache-2.0 | Bundled into the app, with its WebAssembly binary (watertight STL export). Also used by `print-export.mjs`. |
| [esbuild](https://github.com/evanw/esbuild) | 0.28.2 | MIT | Build tool only. Not in the app bundle. |

`dist/offshape.html` contains minified copies of the three MIT packages above and manifold-3d with its WebAssembly binary (Apache-2.0).
