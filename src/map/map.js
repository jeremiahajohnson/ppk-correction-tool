import esriConfig from '@arcgis/core/config';
import Map from '@arcgis/core/Map';
import MapView from '@arcgis/core/views/MapView';
import GraphicsLayer from '@arcgis/core/layers/GraphicsLayer';
import WebTileLayer from '@arcgis/core/layers/WebTileLayer';
import Graphic from '@arcgis/core/Graphic';
import Point from '@arcgis/core/geometry/Point';
import Extent from '@arcgis/core/geometry/Extent';
import { classifyImage, countClasses, DEFAULT_THRESHOLDS } from '../core/classify';

esriConfig.assetsPath = './assets';

const COLORS = { good: '#2ecc40', bad: '#ffdc00', failed: '#ff4136' };
const LABELS = { good: 'Good accuracy', bad: 'Poor accuracy', failed: 'Unable to correct' };
let view = null, imgLayer = null, baseLayer = null, state = null, apiKey = '';

const esc = s => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

function imagePos(r) {
  const p = r.status === 'corrected' && r.corrected ? r.corrected : r.original;
  return p && isFinite(p.lat) && isFinite(p.lon) ? p : null;
}

function makeBasemap() {
  // Public Esri World Imagery tiles work without a key; with an API key use the authenticated imagery basemap.
  if (apiKey) { esriConfig.apiKey = apiKey; return 'arcgis/imagery'; }
  return { baseLayers: [new WebTileLayer({
    urlTemplate: 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{level}/{row}/{col}',
    title: 'Esri World Imagery', copyright: 'Esri, Maxar, Earthstar Geographics, and the GIS User Community' })] };
}

function ensureView(container, note) {
  if (view) return view;
  const map = new Map({ basemap: navigator.onLine ? makeBasemap() : undefined });
  imgLayer = new GraphicsLayer({ title: 'Images' });
  baseLayer = new GraphicsLayer({ title: 'Base station' });
  map.addMany([imgLayer, baseLayer]);
  view = new MapView({ container, map, center: [-98, 39], zoom: 3, constraints: { snapToZoom: false }, ui: { components: ['zoom'] } });
  view.popup.dockEnabled = false;
  if (!navigator.onLine) note('Offline: basemap unavailable — showing positions only.');
  view.when(() => {}, e => { console.log('MAPERR ' + (e && (e.message || e.name || JSON.stringify(e)))); note('Map failed to initialise: ' + (e && e.message || '')); });
  let warned = false;
  map.basemap?.baseLayers?.forEach?.(l => view.whenLayerView(l).then(lv => lv, () => { if (!warned) { warned = true; note('Basemap tiles could not be loaded (offline or blocked) — showing positions only.'); } }));
  return view;
}

function render(thresholds) {
  imgLayer.removeAll();
  baseLayer.removeAll();
  const { res } = state;
  const gs = [];
  for (const r of res.images) {
    const p = imagePos(r); if (!p) continue;
    const cls = classifyImage(r, thresholds);
    gs.push(new Graphic({
      geometry: new Point({ longitude: p.lon, latitude: p.lat }),
      symbol: { type: 'simple-marker', style: 'circle', size: 8, color: COLORS[cls], outline: { color: [30, 30, 30, 0.9], width: 0.8 } },
      attributes: { name: r.name, cls: LABELS[cls], quality: r.q === 1 ? 'Fixed' : r.q === 2 ? 'Float' : r.status === 'corrected' ? `Q${r.q}` : '—',
        sd: r.sdH !== undefined ? r.sdH.toFixed(3) + ' m' : '—', shift: r.shiftH !== undefined ? r.shiftH.toFixed(2) + ' m' : '—',
        note: r.status === 'corrected' ? '' : `${r.status}${r.message ? ': ' + r.message : ''} (original EXIF position shown)` },
      popupTemplate: { title: '{name}', content: '<b>{cls}</b><br>Solution: {quality}<br>Horizontal σ: {sd}<br>Shift from original: {shift}<br>{note}' },
    }));
  }
  imgLayer.addMany(gs);
  const b = res.base;
  if (b && isFinite(b.lat)) {
    const pt = new Point({ longitude: b.lon, latitude: b.lat });
    baseLayer.add(new Graphic({ geometry: pt,
      symbol: { type: 'simple-marker', style: 'diamond', size: 16, color: '#0079c1', outline: { color: 'white', width: 2 } },
      attributes: { id: b.id.toUpperCase(), d: b.distanceKm.toFixed(1) },
      popupTemplate: { title: 'Base station {id}', content: 'NOAA CORS base station<br>Baseline: {d} km' } }));
    baseLayer.add(new Graphic({ geometry: pt,
      symbol: { type: 'text', text: `${b.id.toUpperCase()} · ${b.distanceKm.toFixed(1)} km`, color: 'white', haloColor: '#003d66', haloSize: 2, yoffset: -16, font: { size: 12, weight: 'bold' } } }));
  }
}

function legend(thresholds) {
  const c = countClasses(state.res.images, thresholds);
  return ['good', 'bad', 'failed'].map(k => `<span class="lg"><i style="background:${COLORS[k]}"></i>${LABELS[k]}: <b>${c[k]}</b></span>`).join('') +
    `<span class="lg"><i class="dia"></i>Base station</span>`;
}

export function showMap({ container, legendEl, noteEl, res, thresholds }) {
  const note = m => { noteEl.textContent = m; };
  note('');
  state = { res, container, legendEl, noteEl };
  ensureView(container, note);
  render(thresholds);
  legendEl.innerHTML = legend(thresholds);
  const pts = [];
  for (const r of res.images) { const p = imagePos(r); if (p) pts.push(p); }
  if (res.base) pts.push(res.base);
  if (pts.length) {
    const xs = pts.map(p => p.lon), ys = pts.map(p => p.lat);
    const pad = 0.15;
    const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys);
    view.when(() => view.goTo(new Extent({ xmin: Math.min(...xs) - w * pad - 1e-4, xmax: Math.max(...xs) + w * pad + 1e-4,
      ymin: Math.min(...ys) - h * pad - 1e-4, ymax: Math.max(...ys) + h * pad + 1e-4, spatialReference: { wkid: 4326 } }), { animate: false }).catch(() => {}));
  }
}

export function recolor(thresholds) {
  if (!state || !view) return;
  render(thresholds);
  state.legendEl.innerHTML = legend(thresholds);
}

export function setApiKey(k) { apiKey = (k || '').trim(); }
export { DEFAULT_THRESHOLDS };
window.ppkMap = { showMap, recolor, setApiKey, DEFAULT_THRESHOLDS };
