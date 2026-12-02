import * as fs from 'fs';
import * as path from 'path';
import { enuBetween } from './geo';
import { IMAGE_EXTS, ImageMeta, listImages, readImageMeta, writeGpsToJpeg } from './exif';
import { fetchBaseData, BaseData } from './download';
import { InterpOptions, interpolateAt } from './interpolate';
import { Logger } from './net';
import { convertUbx, PpkOptions, runPpk, summarizeQuality } from './ppk';
import { scanRinexObs } from './rinex';
import { loadStations, rankStations, RankedStation, Station } from './stations';
import { utcDaysCovered } from './time';

export interface PipelineConfig {
  imageDir: string;
  roverFile: string;
  cacheDir: string;
  outputDir?: string;
  /** Offset (minutes east of UTC) assumed for EXIF local times lacking offset tags. */
  assumedUtcOffsetMin?: number;
  /** Force a base station ID (e.g. "p041"), skipping automatic selection. */
  baseStation?: string;
  /** Station IDs never to use as base (e.g. the rover itself in tests). */
  excludeStations?: string[];
  maxBaselineKm?: number;
  /** Seconds of padding around first/last image when processing rover data. */
  windowPaddingSec?: number;
  /** Use per-image gps_to_camera_offset from a Skydio imagelog.json found in the image folder (default true). */
  useImageLog?: boolean;
  interp?: InterpOptions;
  ppk?: PpkOptions;
  /** Override the station list (used by tests). */
  stations?: Station[];
}

export interface ProgressEvent { stage: string; current?: number; total?: number }

export interface ImageResult {
  name: string;
  status: 'corrected' | 'skipped' | 'error';
  message?: string;
  utcMs?: number;
  original?: { lat?: number; lon?: number; alt?: number };
  corrected?: { lat: number; lon: number; alt: number };
  shiftH?: number;
  q?: number;
  sdH?: number;
}

export interface PipelineResult {
  base?: { id: string; distanceKm: number; positionSource: string; lat: number; lon: number };
  quality?: { total: number; fix: number; float: number; other: number };
  images: ImageResult[];
  corrected: number;
  outputDir?: string;
  reportFile?: string;
}

export async function runPipeline(cfg: PipelineConfig, log: Logger, progress: (p: ProgressEvent) => void = () => {}): Promise<PipelineResult> {
  if (!fs.existsSync(cfg.imageDir)) throw new Error(`Image folder not found: ${cfg.imageDir}`);
  if (!fs.existsSync(cfg.roverFile)) throw new Error(`Rover file not found: ${cfg.roverFile}`);
  const files = listImages(cfg.imageDir);
  if (!files.length) throw new Error(`No JPEG images found in ${cfg.imageDir} (supported: ${[...IMAGE_EXTS].join(', ')})`);
  const tzOffset = cfg.assumedUtcOffsetMin ?? -new Date().getTimezoneOffset();

  progress({ stage: 'Reading image metadata', current: 0, total: files.length });
  log(`Reading EXIF from ${files.length} images…`);
  const metas: ImageMeta[] = [];
  for (let i = 0; i < files.length; i++) {
    metas.push(await readImageMeta(files[i], tzOffset));
    progress({ stage: 'Reading image metadata', current: i + 1, total: files.length });
  }
  const timed = metas.filter(m => m.utcMs !== undefined);
  if (!timed.length) throw new Error('None of the images have a usable EXIF capture time.');
  const noTime = metas.length - timed.length;
  if (noTime) log(`Warning: ${noTime} image(s) have no capture time and will be skipped.`);
  const assumed = timed.filter(m => m.timeSource === 'exif+assumed-offset').length;
  if (assumed) log(`Note: ${assumed} image(s) have no time-zone information; assuming UTC${tzOffset >= 0 ? '+' : ''}${(tzOffset / 60).toFixed(2)} h for their EXIF local time. Adjust "assumed UTC offset" if this is wrong.`);

  const times = timed.map(m => m.utcMs!);
  const t0 = Math.min(...times), t1 = Math.max(...times);
  const withPos = metas.filter(m => m.lat !== undefined && m.lon !== undefined);
  if (!withPos.length) throw new Error('No image has EXIF GPS coordinates; cannot locate the flight to choose a base station.');
  const med = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  const lat = med(withPos.map(m => m.lat!)), lon = med(withPos.map(m => m.lon!));
  const span = new Date(t0).toISOString() + ' → ' + new Date(t1).toISOString();
  log(`Flight location ≈ ${lat.toFixed(5)}, ${lon.toFixed(5)}; UTC window ${span}`);

  const pad = (cfg.windowPaddingSec ?? 60) * 1000;
  const wStart = t0 - pad, wEnd = t1 + pad;
  const workDir = path.join(cfg.cacheDir, 'runs', new Date().toISOString().replace(/[:.]/g, '-'));
  fs.mkdirSync(workDir, { recursive: true });

  // Rover observations
  progress({ stage: 'Preparing rover data' });
  let roverObs = cfg.roverFile;
  if (/\.(ubx)$/i.test(roverObs)) roverObs = await convertUbx(roverObs, workDir, log);
  const roverInfo = scanRinexObs(fs.readFileSync(roverObs, 'latin1').slice(0, 20_000_000));
  if (roverInfo.firstEpochMs !== undefined && roverInfo.lastEpochMs !== undefined) {
    // RINEX times are GPST; leap seconds (<=18 s) are negligible for this coverage check.
    if (roverInfo.lastEpochMs + 30000 < t0 || roverInfo.firstEpochMs - 30000 > t1) {
      throw new Error(`Rover data (${new Date(roverInfo.firstEpochMs).toISOString()} → ${new Date(roverInfo.lastEpochMs).toISOString()}) does not overlap the image times (${span}). Check the camera clock / time-zone settings.`);
    }
  }

  // Base station selection + download
  progress({ stage: 'Selecting base station' });
  const days = utcDaysCovered(wStart, wEnd);
  const excluded = new Set((cfg.excludeStations ?? []).map(x => x.toLowerCase()));
  const stations = (cfg.stations ?? await loadStations(cfg.cacheDir, log)).filter(s => !excluded.has(s.id));
  let candidates: RankedStation[];
  if (cfg.baseStation) {
    const id = cfg.baseStation.toLowerCase();
    const s = stations.find(x => x.id === id);
    if (!s) throw new Error(`Base station "${cfg.baseStation}" not found in the NOAA CORS station list.`);
    candidates = [{ ...s, distanceKm: 0 }];
    const r = rankStations([s], lat, lon, { startMs: wStart, endMs: wEnd, limit: 1 })[0];
    if (r) candidates = [r];
  } else {
    candidates = rankStations(stations, lat, lon, { startMs: wStart, endMs: wEnd, maxDistanceKm: cfg.maxBaselineKm ?? 100, limit: 12 });
    if (!candidates.length) throw new Error(`No NOAA CORS stations with data for ${span} within ${cfg.maxBaselineKm ?? 100} km of the flight.`);
  }
  let base: BaseData | undefined;
  let chosen: RankedStation | undefined;
  for (const c of candidates) {
    log(`Trying base station ${c.id.toUpperCase()} (${c.distanceKm.toFixed(1)} km away)…`);
    progress({ stage: `Downloading ${c.id.toUpperCase()} data` });
    const b = await fetchBaseData(c.id, days, { cacheDir: cfg.cacheDir, log });
    if (b) { base = b; chosen = c; break; }
    log(`  ${c.id.toUpperCase()} unusable; trying next nearest.`);
  }
  if (!base || !chosen) throw new Error('Could not obtain base-station data from any candidate station (check internet connection / data availability for that date).');
  log(`Using base ${chosen.id.toUpperCase()}, baseline ${chosen.distanceKm.toFixed(1)} km, coordinates: ${base.positionSource}.`);
  if (chosen.distanceKm > 30) log(`Warning: baseline is ${chosen.distanceKm.toFixed(0)} km; ambiguity fixing may be unreliable and accuracy degrades with distance.`);

  // PPK
  progress({ stage: 'Running PPK (rnx2rtkp)' });
  const ppk = await runPpk({
    roverObs, baseObs: base.obsFiles, nav: base.navFiles, basePosition: base.position,
    startUtcMs: wStart, endUtcMs: wEnd, workDir, options: cfg.ppk, log,
  });
  const quality = summarizeQuality(ppk.epochs);
  log(`PPK solution: ${quality.total} epochs — fixed ${quality.fix}, float ${quality.float}, other ${quality.other}.`);
  if (!quality.total) throw new Error('PPK produced no solution epochs. Check that rover and base data overlap in time and share constellations/frequencies.');
  if (quality.fix + quality.float === 0) throw new Error('PPK produced only single/DGPS solutions (no float/fixed). Rover observations are probably single-frequency or too far from the base.');

  // Apply to images
  const outDir = cfg.outputDir ?? path.join(path.dirname(path.resolve(cfg.imageDir)), path.basename(path.resolve(cfg.imageDir)) + '_ppk_corrected');
  if (path.resolve(outDir) === path.resolve(cfg.imageDir)) throw new Error('Output folder must differ from the image folder.');
  fs.mkdirSync(outDir, { recursive: true });
  const imageLog = cfg.useImageLog === false ? new Map<string, { east: number; north: number; down: number }>() : loadImageLogOffsets(cfg.imageDir);
  if (imageLog.size) log(`Using per-image antenna→camera offsets from imagelog.json (${imageLog.size} entries).`);
  const results: ImageResult[] = [];
  for (let i = 0; i < metas.length; i++) {
    const m = metas[i];
    progress({ stage: 'Correcting images', current: i + 1, total: metas.length });
    const r: ImageResult = { name: m.name, status: 'skipped', utcMs: m.utcMs, original: { lat: m.lat, lon: m.lon, alt: m.alt } };
    results.push(r);
    if (m.error) { r.status = 'error'; r.message = `EXIF read error: ${m.error}`; continue; }
    if (m.utcMs === undefined) { r.message = 'no capture time'; continue; }
    const ip = interpolateAt(ppk.epochs, m.utcMs, { ...cfg.interp, enuOffset: cfg.interp?.enuOffset ?? imageLog.get(m.name) });
    if (!ip.ok) { r.message = ip.reason; continue; }
    try {
      const src = fs.readFileSync(m.file);
      const out = writeGpsToJpeg(src, { lat: ip.lat!, lon: ip.lon!, alt: ip.h! });
      const dest = path.join(outDir, m.name);
      const st = fs.statSync(m.file);
      fs.writeFileSync(dest, out);
      fs.utimesSync(dest, st.atime, st.mtime);
      r.status = 'corrected'; r.corrected = { lat: ip.lat!, lon: ip.lon!, alt: ip.h! };
      r.q = ip.q; r.sdH = ip.sdH;
      if (m.lat !== undefined && m.lon !== undefined) {
        const d = enuBetween({ lat: m.lat, lon: m.lon, h: 0 }, { lat: ip.lat!, lon: ip.lon!, h: 0 });
        r.shiftH = Math.hypot(d.e, d.n);
      }
    } catch (e) {
      r.status = 'error'; r.message = (e as Error).message;
    }
  }

  const reportDir = outDir;
  const reportFile = path.join(reportDir, 'ppk_report.csv');
  const csv = ['file,status,utc,orig_lat,orig_lon,orig_alt,new_lat,new_lon,new_alt,horiz_shift_m,q,sd_h_m,message',
    ...results.map(r => [
      r.name, r.status, r.utcMs ? new Date(r.utcMs).toISOString() : '',
      r.original?.lat ?? '', r.original?.lon ?? '', r.original?.alt ?? '',
      r.corrected?.lat.toFixed(9) ?? '', r.corrected?.lon.toFixed(9) ?? '', r.corrected?.alt.toFixed(3) ?? '',
      r.shiftH?.toFixed(3) ?? '', r.q ?? '', r.sdH?.toFixed(3) ?? '', JSON.stringify(r.message ?? ''),
    ].join(','))].join('\n') + '\n';
  fs.writeFileSync(reportFile, csv);
  fs.copyFileSync(ppk.posFile, path.join(reportDir, 'ppk_solution.pos'));
  // Small sidecar files (logs/metadata) travel with the corrected images; large raw GNSS files do not.
  for (const f of fs.readdirSync(cfg.imageDir)) {
    const full = path.join(cfg.imageDir, f);
    if (/\.(json|txt|csv)$/i.test(f) && fs.statSync(full).size < 5_000_000) fs.copyFileSync(full, path.join(outDir, f));
  }

  const corrected = results.filter(r => r.status === 'corrected').length;
  log(`Done: ${corrected}/${results.length} images corrected. Report: ${reportFile}`);
  const result: PipelineResult = { base: { id: chosen.id, distanceKm: chosen.distanceKm, positionSource: base.positionSource, lat: chosen.lat, lon: chosen.lon }, quality, images: results, corrected, outputDir: outDir, reportFile };
  try { fs.writeFileSync(path.join(reportDir, 'ppk_result.json'), JSON.stringify(result)); } catch { /* optional */ }
  return result;
}

function loadImageLogOffsets(dir: string): Map<string, { east: number; north: number; down: number }> {
  const out = new Map<string, { east: number; north: number; down: number }>();
  const f = path.join(dir, 'imagelog.json');
  try {
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    for (const e of j.ImageLog ?? []) {
      const o = e.gps_to_camera_offset;
      if (e.filename && o && isFinite(o.east_m) && isFinite(o.north_m) && isFinite(o.down_m)) out.set(e.filename, { east: o.east_m, north: o.north_m, down: o.down_m });
    }
  } catch { /* no usable image log */ }
  return out;
}
