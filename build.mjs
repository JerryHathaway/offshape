// Bundles app.js, engine.js, the libraries and style.css into ONE html file that
// opens by double-click (no server, no internet).
//   npm install
//   npm run build   (writes dist/offshape.html and docs/index.html for GitHub Pages)
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const OUT = 'dist/offshape.html';

// The export library (manifold-3d) and its wasm are embedded, so Export STL works offline.
// app.js imports ./manifold-loader.js; the bundle uses manifold-loader.bundle.js instead.
const useBundledLoader = {
  name: 'bundled-manifold-loader',
  setup(b) {
    b.onResolve({ filter: /manifold-loader\.js$/ }, () => ({ path: join(here, 'manifold-loader.bundle.js') }));
  },
};
const js = (await build({
  entryPoints: [join(here, 'app.js')],
  bundle: true, format: 'iife', minify: true, write: false, target: 'es2020',
  plugins: [useBundledLoader],
  loader: { '.wasm': 'binary' },
  external: ['node:module', 'node:fs', 'node:path', 'node:url'], // only reached when running in Node
  define: { 'import.meta.url': '"https://offshape.invalid/"' },
  logLevel: 'error',
})).outputFiles[0].text.replace(/<\/script/gi, '<\\/script');

const css = readFileSync(join(here, 'style.css'), 'utf8');
let html = readFileSync(join(here, 'index.html'), 'utf8');
html = html
  .replace(/<script type="importmap">[\s\S]*?<\/script>\s*/, '')
  .replace(/<link rel="stylesheet" href="style.css">/, () => `<style>\n${css}\n</style>`)
  .replace(/<script type="module" src="app.js"><\/script>/, () => `<script>\n${js}\n</script>`);

mkdirSync(join(here, 'dist'), { recursive: true });
writeFileSync(join(here, OUT), html);
mkdirSync(join(here, 'docs'), { recursive: true }); // GitHub Pages serves this folder
writeFileSync(join(here, 'docs', 'index.html'), html);
writeFileSync(join(here, 'docs', '.nojekyll'), '');
console.log('wrote', OUT, (html.length / 1024).toFixed(0) + ' KB');
