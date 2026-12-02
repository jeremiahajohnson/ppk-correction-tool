import * as fs from 'fs';
import * as path from 'path';
import exifr from 'exifr';
import piexif from 'piexifjs';
import { exifLocalToUtcMs, parseOffsetMinutes } from './time';

export const IMAGE_EXTS = new Set(['.jpg', '.jpeg']);

export interface ImageMeta {
  file: string;
  name: string;
  lat?: number;
  lon?: number;
  alt?: number;
  /** UTC epoch ms of exposure, if it could be determined. */
  utcMs?: number;
  timeSource?: 'gps' | 'exif+offset' | 'exif+assumed-offset';
  error?: string;
}

export function listImages(dir: string): string[] {
  return fs.readdirSync(dir)
    .filter(f => !f.startsWith('.') && IMAGE_EXTS.has(path.extname(f).toLowerCase()))
    .sort()
    .map(f => path.join(dir, f));
}

/**
 * Determine the UTC capture time from parsed EXIF values.
 * Priority: GPS date/time stamps (UTC) > DateTimeOriginal + OffsetTimeOriginal > DateTimeOriginal + fallbackOffsetMin.
 */
export function resolveCaptureTime(tags: Record<string, any>, fallbackOffsetMin: number): { utcMs?: number; source?: ImageMeta['timeSource'] } {
  const gd = tags.GPSDateStamp, gt = tags.GPSTimeStamp;
  const dt: string | undefined = typeof tags.DateTimeOriginal === 'string' ? tags.DateTimeOriginal : typeof tags.CreateDate === 'string' ? tags.CreateDate : undefined;
  const sub = tags.SubSecTimeOriginal ?? tags.SubSecTime;
  if (gd && Array.isArray(gt) && gt.length === 3) {
    const [h, m, s] = gt.map(Number);
    const dm = /(\d{4})[:\-](\d{2})[:\-](\d{2})/.exec(String(gd));
    if (dm) {
      const ms = Date.UTC(+dm[1], +dm[2] - 1, +dm[3], h, m, Math.floor(s)) + Math.round((s % 1) * 1000);
      // Whole-second GPS stamps: borrow the sub-second part from the EXIF subsecond tag if consistent.
      return { utcMs: ms, source: 'gps' };
    }
  }
  if (dt) {
    const off = parseOffsetMinutes(tags.OffsetTimeOriginal ?? tags.OffsetTime);
    const ms = exifLocalToUtcMs(dt, sub, off ?? fallbackOffsetMin);
    if (ms !== undefined) return { utcMs: ms, source: off !== undefined ? 'exif+offset' : 'exif+assumed-offset' };
  }
  return {};
}

export async function readImageMeta(file: string, fallbackOffsetMin: number): Promise<ImageMeta> {
  const meta: ImageMeta = { file, name: path.basename(file) };
  try {
    const tags: Record<string, any> = await exifr.parse(file, {
      tiff: true, exif: true, gps: true, xmp: false, translateValues: false, reviveValues: false, mergeOutput: true,
    }) ?? {};
    if (typeof tags.latitude === 'number') meta.lat = tags.latitude;
    if (typeof tags.longitude === 'number') meta.lon = tags.longitude;
    if (typeof tags.GPSAltitude === 'number') meta.alt = tags.GPSAltitude * (Number(tags.GPSAltitudeRef?.[0] ?? tags.GPSAltitudeRef) === 1 ? -1 : 1);
    const t = resolveCaptureTime(tags, fallbackOffsetMin);
    meta.utcMs = t.utcMs; meta.timeSource = t.source;
  } catch (e) {
    meta.error = (e as Error).message;
  }
  return meta;
}

function toDmsRational(deg: number): Array<[number, number]> {
  const a = Math.abs(deg);
  let d = Math.floor(a);
  let m = Math.floor((a - d) * 60);
  let s = Math.round(((a - d) * 60 - m) * 60 * 1e6) / 1e6;
  if (s >= 60) { s -= 60; m += 1; }
  if (m >= 60) { m -= 60; d += 1; }
  return [[d, 1], [m, 1], [Math.round(s * 1e6), 1e6]];
}

export interface GpsWrite { lat: number; lon: number; alt: number }

/** Return JPEG bytes with GPS lat/lon/alt replaced. Other EXIF is preserved. */
export function writeGpsToJpeg(jpeg: Buffer, gps: GpsWrite): Buffer {
  const bin = jpeg.toString('binary');
  let exifObj: any;
  try { exifObj = piexif.load(bin); } catch { exifObj = { '0th': {}, Exif: {}, GPS: {}, Interop: {}, '1st': {}, thumbnail: null }; }
  const G = piexif.GPSIFD;
  const g: Record<number, any> = exifObj.GPS ?? {};
  g[G.GPSVersionID] = [2, 3, 0, 0];
  g[G.GPSLatitudeRef] = gps.lat >= 0 ? 'N' : 'S';
  g[G.GPSLatitude] = toDmsRational(gps.lat);
  g[G.GPSLongitudeRef] = gps.lon >= 0 ? 'E' : 'W';
  g[G.GPSLongitude] = toDmsRational(gps.lon);
  g[G.GPSAltitudeRef] = gps.alt < 0 ? 1 : 0;
  g[G.GPSAltitude] = [Math.round(Math.abs(gps.alt) * 1000), 1000];
  g[G.GPSMapDatum] = 'WGS-84';
  g[G.GPSDifferential] = 1;
  exifObj.GPS = g;
  const dumped = piexif.dump(exifObj);
  return Buffer.from(piexif.insert(dumped, bin), 'binary');
}
