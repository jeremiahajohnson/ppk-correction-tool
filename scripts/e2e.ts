/**
 * End-to-end check using real public data: one NOAA CORS station acts as the "drone" (rover),
 * its neighbours as the base. Synthetic JPEGs get timestamps (and deliberately wrong GPS), and the
 * pipeline's corrected positions are compared against the rover's published coordinates.
 * Run: npx tsx scripts/e2e.ts [roverStation] [YYYY-MM-DD]
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import piexif from 'piexifjs';
import exifr from 'exifr';
import { getBaseObsDay, getStationCoord, coordAtEpoch } from '../src/core/download';
import { ecefToLlh, enuBetween } from '../src/core/geo';
import { runPipeline } from '../src/core/pipeline';
import { loadStations } from '../src/core/stations';
import { pad } from '../src/core/time';
import { writeGpsToJpeg } from '../src/core/exif';

const TINY_JPEG = '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k=';

(async () => {
  const rover = (process.argv[2] ?? 'azam').toLowerCase();
  const date = process.argv[3] ?? '2025-04-10';
  const day = Date.parse(date + 'T00:00:00Z');
  const cache = path.join(os.tmpdir(), 'ppk-e2e-cache');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ppk-e2e-'));
  const log = (m: string) => console.log(m);

  const roverObs = await getBaseObsDay(rover, day, { cacheDir: cache, log });
  if (!roverObs) throw new Error('rover data unavailable');
  const coord = (await getStationCoord(rover, { cacheDir: cache, log }))!;
  const truth = ecefToLlh(coordAtEpoch(coord, day + 13 * 3600e3));
  console.log('truth', truth);

  // 20 "photos" at 7.5 s spacing, starting 15:00:00 UTC (some between the 30 s rover epochs)
  const imgDir = path.join(work, 'images'); fs.mkdirSync(imgDir);
  const start = day + 15 * 3600e3;
  for (let i = 0; i < 20; i++) {
    const t = new Date(start + i * 7500);
    const dt = `${t.getUTCFullYear()}:${pad(t.getUTCMonth() + 1)}:${pad(t.getUTCDate())} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}:${pad(t.getUTCSeconds())}`;
    const exif = { '0th': {}, Exif: { [piexif.ExifIFD.DateTimeOriginal]: dt, [piexif.ExifIFD.SubSecTimeOriginal]: pad(t.getUTCMilliseconds(), 3) }, GPS: {}, '1st': {} };
    const base = piexif.insert(piexif.dump(exif), Buffer.from(TINY_JPEG, 'base64').toString('binary'));
    // Deliberately wrong "standalone GPS" position: ~3 m off horizontally, 10 m high
    const jpg = writeGpsToJpeg(Buffer.from(base, 'binary'), { lat: truth.lat + 3e-5, lon: truth.lon + 2e-5, alt: truth.h + 10 }).toString('binary');
    fs.writeFileSync(path.join(imgDir, `IMG_${pad(i, 4)}.JPG`), Buffer.from(jpg, 'binary'));
  }

  const res = await runPipeline({
    imageDir: imgDir, roverFile: roverObs, cacheDir: cache, outputDir: path.join(work, 'out'),
    excludeStations: [rover], assumedUtcOffsetMin: 0, interp: { quality: 'float', maxGapSec: 31 }, ppk: { arMode: 'fix-and-hold' },
  }, log);

  const errs: number[] = [], ups: number[] = [];
  for (const f of fs.readdirSync(res.outputDir!).filter(f => f.endsWith('.JPG'))) {
    const t: any = await exifr.parse(path.join(res.outputDir!, f), { gps: true, translateValues: false });
    const d = enuBetween(truth, { lat: t.latitude, lon: t.longitude, h: t.GPSAltitude });
    errs.push(Math.hypot(d.e, d.n)); ups.push(d.u);
  }
  const rms = (a: number[]) => Math.sqrt(a.reduce((s, x) => s + x * x, 0) / a.length);
  console.log(`base ${res.base?.id} ${res.base?.distanceKm.toFixed(1)} km; quality`, res.quality);
  console.log(`corrected ${res.corrected}/${res.images.length}; horizontal RMS vs truth ${rms(errs).toFixed(3)} m, vertical RMS ${rms(ups).toFixed(3)} m`);
  console.log('output', res.outputDir);
  if (res.corrected < 15 || rms(errs) > 0.5) { console.error('E2E FAILED'); process.exit(1); }
  console.log('E2E OK');
})().catch(e => { console.error(e); process.exit(1); });
