# Offshape v1.0

A very small parametric CAD program that runs in the browser. No backend. The built app is one HTML file that opens by double-click, with no server and no internet.

It opens on the Primitives tab with one cone, point up, in the middle of the grid. It also ships with an example part, a wall bracket for Lego Speed Champions cars (see below), that you load with Open.

## What it does
- **Variables:** named values and expressions (`plate_w/2 - hole_inset`). Plain numbers get a slider; formulas stay typed. Change one and the whole part rebuilds.
- **Extrude:** a rectangle or circle sketched on the Top, Front or Right plane, extruded as Add or Cut. Rectangles can be chamfered (all edges, or only one face). Circles can have chamfered ends. Shapes can be rotated.
- **Pattern:** repeats an earlier Extrude or shape at a spacing in X, Y and Z.
- **Primitives tab:** build from scratch with a cube, sphere, cylinder, cone, pyramid or torus.
  - **Sizes:** Width (X), Depth (Y) and Height (Z) sliders on every shape, so a sphere can become a spheroid and a thin cylinder a disk. Pyramids have a Sides slider (3 to 12) and tori a Tube width slider. The smallest size is 0.5 mm.
  - **Placement:** Position (center) sliders for X, Y and Z, and Rotate X, Y and Z sliders with a 15 degree snap and a Zero button. A new shape lands to the right of everything, with its base level with the lowest point.
  - **Slider range:** 0.1x, 1x and 10x buttons scale the range and step of every length slider.
  - **Scale:** a percent slider and box (10% to 1000%) resizes the shape about its center.
  - **Add or Cut:** a shape can be added to the part or cut out of what is above it in the list. Order matters for cuts, so the list has up and down arrows. Duplicate copies a shape beside the original.
  - **Same part:** shapes are features of the same model, so Undo, Save, Open and Export STL work as before, and the Parametric tab lists them too. Sizes accept numbers, variables and formulas.
  - **Not included:** linked instances and layers. STEP export does not cover shapes.
- **Feature tree:** select, reorder, suppress or delete features. The selected feature shows as a wireframe ghost.
- **Undo / redo** (Ctrl+Z, Ctrl+Y), autosave in the browser, Save / Open as `.offshape.json`.
- **Print orientation** menu: rotates the preview and the exported STL so the part rests on the bed.
- **Clear workspace** (the large button, top right): goes back to the starting state, one cone on the Primitives tab in the "As designed" view. It asks first, and Undo brings your work back.
- **Units button** (top bar): switches the display between millimetres and inches. It changes only what you see and how plain numbers are read, and it is remembered in the browser. The saved project and the STL stay in millimetres.
  - Plain numbers in a box are read in the current unit. In a formula, numbers are millimetres unless you write a suffix, such as `plate_w - 0.25in` or `6mm`, so `2*x` keeps its meaning in both modes.
  - Every variable is treated as a length, so a unitless variable (such as a count) will also show in inches.
  - Rotation stays in degrees. Pattern Count is never converted.
- **Export STL.** A watertight STL in millimetres, Z is up. See "Export STL is watertight" below.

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

## Export STL is watertight
The preview is built with three-bvh-csg, which leaves T-junctions (open edges) where booleans meet. On the example part, PrusaSlicer reported thousands of open edges, and its automatic repair changed the volume from about 12.5 cm3 to about 9.1 cm3. So the **Export STL** button does not export the preview mesh. It rebuilds the part with [manifold-3d](https://github.com/elalish/manifold), which guarantees a closed manifold solid, and writes that.

- **What you get:** a binary STL in millimetres, in the print orientation chosen in the top bar. Every edge is shared by exactly two triangles (tested on the example part, the default plate and a part made of shapes), and the volume matches the preview within 0.1%.
- **First click:** the export library starts up on the first click, so it takes a moment. It is embedded in the page, so it works offline.
- **If it fails:** a message names the feature that could not be built (for example a cut with nothing above it).
- **Units:** the file is always millimetres, whatever the Units button shows. When importing into CAD, pick millimetres if it asks.

The same code runs from the command line:

    npm install
    npm run print-export                       # example part, writes print/hanger-as|side|back.stl
    node print-export.mjs my-part.offshape.json out as

The three orientations are `as` (as designed), `side` (X end up) and `back` (back face down).

## Example part: Speed Champions wall bracket
`examples/speed-champions-hanger.offshape.json` (load it with **Open**). It is a wall plate with two arch-shaped cradles that hold one axle's tyres, a centre screw hole with a counterbore, and chamfers everywhere except the wall-side face.

**These dimensions are not verified against a real car.**
- Sourced: tyre diameter 24 mm and width 12 mm (LEGO part 18977 on 8-stud-wide cars).
- Placeholders: `track_outer` (70 mm, from a published model width), `clear` (0.6 mm) and the gap between tyre and body arch.
- Not tested: fit on a real car, strength, and a printed part. Print one bracket and measure before printing more.

## Trademarks
Offshape is an independent project. It is not affiliated with, endorsed by or connected to Onshape or PTC Inc. Onshape is a trademark of PTC Inc.

LEGO and Speed Champions are trademarks of the LEGO Group, which does not sponsor, authorize or endorse this project.

## License
No license has been chosen for this project yet. Third-party licenses are listed in `THIRD_PARTY_LICENSES.md`.
