const $ = id => document.getElementById(id);
const store = { get: (k, d) => localStorage.getItem('ppk.' + k) ?? d, set: (k, v) => localStorage.setItem('ppk.' + k, v) };
const persisted = ['tz', 'timeOffset', 'quality', 'station', 'maxBaseline', 'freq', 'lvF', 'lvR', 'lvD'];
$('tz').value = store.get('tz', String(-new Date().getTimezoneOffset() / 60));
for (const k of persisted) { const v = store.get(k); if (v !== null && v !== undefined) $(k).value = v; $(k).addEventListener('change', () => store.set(k, $(k).value)); }

let outputPath = null;
$('pickImages').onclick = async () => { const p = await window.ppk.pickFolder(); if (p) $('imageDir').value = p; };
$('pickOut').onclick = async () => { const p = await window.ppk.pickFolder(); if (p) $('outputDir').value = p; };
$('pickRover').onclick = async () => { const p = await window.ppk.pickRover(); if (p) $('roverFile').value = p; };
$('openOut').onclick = () => outputPath && window.ppk.openPath(outputPath);

function log(m) { const l = $('log'); l.textContent += m + '\n'; l.scrollTop = l.scrollHeight; }
window.ppk.onLog(log);
window.ppk.onProgress(p => {
  $('status').textContent = p.stage + (p.total ? ` (${p.current}/${p.total})` : '');
  if (p.total) { $('bar').max = p.total; $('bar').value = p.current; } else { $('bar').removeAttribute('value'); }
});

var lastResult = null;
const thresholds = () => ({ goodMaxSdH: parseFloat($('goodSd').value) || 0.1, requireFix: $('goodFix').checked });
function showMapPanel() {
  $('mapPanel').hidden = false;
  window.ppkMap.setApiKey($('apiKey').value);
  window.ppkMap.showMap({ container: $('map'), legendEl: $('legend'), noteEl: $('mapNote'), res: lastResult, thresholds: thresholds() });
}
for (const id of ['goodSd', 'goodFix']) $(id).addEventListener('change', () => { store.set(id, $(id).type === 'checkbox' ? $(id).checked : $(id).value); lastResult && window.ppkMap.recolor(thresholds()); });
$('apiKey').value = store.get('apiKey', ''); $('apiKey').addEventListener('change', () => { store.set('apiKey', $('apiKey').value); });
$('goodSd').value = store.get('goodSd', '0.10'); $('goodFix').checked = store.get('goodFix', 'true') !== 'false';
const esc = s => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

function renderResult(res) {
  outputPath = res.outputDir; $('openOut').disabled = false;
  $('status').textContent = `Done — ${res.corrected}/${res.images.length} images corrected`; $('status').className = res.corrected ? 'ok' : 'bad';
  const q = res.quality;
  lastResult = res; showMapPanel();
  const rows = res.images.map(i => `<tr><td>${esc(i.name)}</td><td class="${i.status === 'corrected' ? 'ok' : 'bad'}">${i.status}${i.message ? ': ' + esc(i.message) : ''}</td><td>${i.shiftH !== undefined ? i.shiftH.toFixed(2) + ' m' : ''}</td><td>${i.q === 1 ? 'fix' : i.q === 2 ? 'float' : ''}</td></tr>`).join('');
  $('summary').innerHTML = `<p>Base <b>${esc(res.base.id.toUpperCase())}</b> (${res.base.distanceKm.toFixed(1)} km). PPK epochs: ${q.total} (fixed ${q.fix}, float ${q.float}).</p><table><tr><th>Image</th><th>Result</th><th>Horizontal shift</th><th>Solution</th></tr>${rows}</table>`;
}

$('run').onclick = async () => {
  if (!$('imageDir').value || !$('roverFile').value) { log('Please choose an image folder and a rover GNSS file.'); return; }
  $('run').disabled = true; $('openOut').disabled = true; $('mapPanel').hidden = true; $('log').textContent = ''; $('summary').innerHTML = '';
  const num = (id, d = 0) => { const v = parseFloat($(id).value); return isFinite(v) ? v : d; };
  const cfg = {
    imageDir: $('imageDir').value, roverFile: $('roverFile').value,
    outputDir: $('outputDir').value || undefined,
    assumedUtcOffsetMin: Math.round(num('tz') * 60),
    baseStation: $('station').value.trim() || undefined, maxBaselineKm: num('maxBaseline', 100),
    interp: { timeOffsetSec: num('timeOffset'), quality: $('quality').value, leverArm: { forward: num('lvF'), right: num('lvR'), down: num('lvD') } },
    ppk: { frequency: $('freq').value },
  };
  const r = await window.ppk.run(cfg);
  $('run').disabled = false;
  if (!r.ok) { $('status').textContent = 'Failed'; $('status').className = 'bad'; $('summary').innerHTML = `<div class="bad">${esc(r.error)}</div>`; return; }
  renderResult(r.result);
};

window.ppk.lastResult().then(res => { if (res && res.images) { log('Showing results of the previous run.'); renderResult(res); } });
