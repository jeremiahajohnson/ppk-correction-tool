// Bundles the Esri ArcGIS Maps SDK map module + its runtime assets locally (no CDN needed).
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..'), out = path.join(root, 'dist', 'renderer');
fs.mkdirSync(out, { recursive: true });
require('esbuild').buildSync({
  entryPoints: [path.join(root, 'src', 'map', 'map.js')], bundle: true, format: 'iife', platform: 'browser',
  outfile: path.join(out, 'map.bundle.js'), minify: true, loader: { '.css': 'empty' }, logLevel: 'warning',
});
const assets = path.join(root, 'node_modules', '@arcgis', 'core', 'assets');
const dst = path.join(out, 'assets');
fs.rmSync(dst, { recursive: true, force: true });
fs.cpSync(assets, dst, { recursive: true });
