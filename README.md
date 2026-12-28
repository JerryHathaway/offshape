# Offshape v1.0

A very small parametric CAD program that runs in the browser. No backend. The built app is one HTML file that opens by double-click, with no server and no internet.

It ships with one example part, a wall bracket for Lego Speed Champions cars, that is also the starting model.

## What it does
- **Variables:** named values and expressions (`plate_w/2 - hole_inset`). Plain numbers get a slider; formulas stay typed. Change one and the whole part rebuilds.
- **Extrude:** a rectangle or circle sketched on the Top, Front or Right plane, extruded as Add or Cut. Rectangles can be chamfered (all edges, or only one face). Circles can have chamfered ends. Shapes can be rotated.
- **Pattern:** repeats an earlier Extrude at a spacing in X, Y and Z.
- **Feature tree:** select, reorder, suppress or delete features. The selected feature shows as a wireframe ghost.
- **Undo / redo** (Ctrl+Z, Ctrl+Y), autosave in the browser, Save / Open as `.offshape.json`.
- **Print orientation** menu: rotates the preview and the exported STL so the part rests on the bed.
- **Export STL.** Units are millimetres, Z is up. See "Printing" below before slicing the exported file.

## What it does not do
Constraint-based sketches, fillets, revolve, loft, assemblies, drawings or STEP export. The model is a triangle mesh built with boolean operations, not an exact solid, so it suits printing and not machining. Circles are 64-sided. For a cut, make it deeper than the part so no faces coincide.

## Run it
- **Built file:** open `dist/offshape.html` in Chrome or Edge. If `dist/` is missing, run the build (below).
- **From source:** `npm start`, then open http://localhost:8000. This loads the libraries from a CDN, so it needs internet. Opening `index.html` directly from disk does not work, because browsers block module files on `file://`.

## Put it on the web (GitHub Pages)
The built page is one self-contained file, so any static host works. `docs/index.html` is a copy of `dist/offshape.html` for GitHub Pages.
1. Push this folder to a GitHub repository.
2. In the repository: **Settings, Pages, Build and deployment**: Source "Deploy from a branch", Branch `main`, Folder `/docs`, Save.
3. After a minute the app is live at `https://<user>.github.io/<repo>/`.

A public repository gives a public site that anyone with the link can open. No account is needed to use it. Work is saved in the browser, so use Save to keep a `.offshape.json` file.

## Build
    npm install
    npm run build        # writes dist/offshape.html

## Test the geometry engine
    npm test

## Printing: watertight STL
The app's boolean library (three-bvh-csg) can output meshes with T-junctions, so the STL from the **Export STL** button is not guaranteed watertight. On the example part, PrusaSlicer reported thousands of open edges, and its automatic repair changed the volume from about 12.5 cm3 to about 9.1 cm3.

For printing, use the script instead. It rebuilds a project with [manifold-3d](https://github.com/elalish/manifold), which guarantees a closed mesh:

    npm install
    npm run print-export                       # example part, writes print/hanger-as|side|back.stl
    node print-export.mjs my-part.offshape.json out as

The three orientations are `as` (as designed), `side` (X end up) and `back` (back face down). The example part's volume matches the app's within 0.02%.

## Example part: Speed Champions wall bracket
`examples/speed-champions-hanger.offshape.json` (also the app's default). It is a wall plate with two arch-shaped cradles that hold one axle's tyres, a centre screw hole with a counterbore, and chamfers everywhere except the wall-side face.

**These dimensions are not verified against a real car.**
- Sourced: tyre diameter 24 mm and width 12 mm (LEGO part 18977 on 8-stud-wide cars).
- Placeholders: `track_outer` (70 mm, from a published model width), `clear` (0.6 mm) and the gap between tyre and body arch.
- Not tested: fit on a real car, strength, and a printed part. Print one bracket and measure before printing more.

## Trademarks
Offshape is an independent project. It is not affiliated with, endorsed by or connected to Onshape or PTC Inc. Onshape is a trademark of PTC Inc.

LEGO and Speed Champions are trademarks of the LEGO Group, which does not sponsor, authorize or endorse this project.

## License
No license has been chosen for this project yet. Third-party licenses are listed in `THIRD_PARTY_LICENSES.md`.
