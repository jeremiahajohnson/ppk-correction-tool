import * as fs from 'fs';
import * as path from 'path';
import { gunzipSync } from 'fflate';
import { fetchBuffer, Fetcher, Logger } from './net';
import { hatanakaDecompress, isCrinex } from './hatanaka';
import { dayOfYear, pad } from './time';
import { XYZ } from './geo';
import { scanRinexObs } from './rinex';

export const CORS_BASE = 'https://noaa-cors-pds.s3.amazonaws.com';
export const BRDC_BASE = 'https://igs.bkg.bund.de/root_ftp/IGS/BRDC';

export function corsObsUrls(station: string, dayMs: number): { o: string; d: string; name: string } {
  const d = new Date(dayMs);
  const yyyy = d.getUTCFullYear(), ddd = pad(dayOfYear(dayMs), 3), yy = pad(yyyy % 100);
  const base = `${CORS_BASE}/rinex/${yyyy}/${ddd}/${station}/${station}${ddd}0.${yy}`;
  return { o: `${base}o.gz`, d: `${base}d.gz`, name: `${station}${ddd}0.${yy}o` };
}

export function brdcUrl(dayMs: number): { url: string; name: string } {
  const yyyy = new Date(dayMs).getUTCFullYear(), ddd = pad(dayOfYear(dayMs), 3);
  const name = `BRDC00IGS_R_${yyyy}${ddd}0000_01D_MN.rnx`;
  return { url: `${BRDC_BASE}/${yyyy}/${ddd}/${name}.gz`, name };
}

export function coordUrl(station: string): string {
  return `${CORS_BASE}/coord/coord_20/${station}_20.coord.txt`;
}

export interface StationCoord { xyz: XYZ; vel?: XYZ; epoch: number; source: string }

/** Parse an NGS CORS coordinate sheet (ITRF2020 position at epoch 2020.0 + velocity). */
export function parseCoordFile(text: string): StationCoord | undefined {
  const idx = text.indexOf('ITRF2020 POSITION');
  if (idx < 0) return undefined;
  const sec = text.slice(idx, idx + 900);
  const num = (re: RegExp, s: string) => { const m = re.exec(s); return m ? parseFloat(m[1]) : NaN; };
  const x = num(/X\s*=\s*(-?[\d.]+)\s*m/, sec), y = num(/Y\s*=\s*(-?[\d.]+)\s*m/, sec), z = num(/Z\s*=\s*(-?[\d.]+)\s*m/, sec);
  if (![x, y, z].every(isFinite)) return undefined;
  const vi = text.indexOf('ITRF2020 VELOCITY');
  let vel: XYZ | undefined;
  if (vi >= 0) {
    const vs = text.slice(vi, vi + 500);
    const vx = num(/VX\s*=\s*(-?[\d.]+)\s*m/, vs), vy = num(/VY\s*=\s*(-?[\d.]+)\s*m/, vs), vz = num(/VZ\s*=\s*(-?[\d.]+)\s*m/, vs);
    if ([vx, vy, vz].every(isFinite)) vel = { x: vx, y: vy, z: vz };
  }
  return { xyz: { x, y, z }, vel, epoch: 2020.0, source: 'NGS ITRF2020 coordinate sheet' };
}

export function decimalYear(utcMs: number): number {
  const y = new Date(utcMs).getUTCFullYear();
  const a = Date.UTC(y, 0, 1), b = Date.UTC(y + 1, 0, 1);
  return y + (utcMs - a) / (b - a);
}

/** Propagate coordinate to the observation epoch using velocity. */
export function coordAtEpoch(c: StationCoord, utcMs: number): XYZ {
  if (!c.vel) return c.xyz;
  const dt = decimalYear(utcMs) - c.epoch;
  return { x: c.xyz.x + c.vel.x * dt, y: c.xyz.y + c.vel.y * dt, z: c.xyz.z + c.vel.z * dt };
}

export interface BaseData {
  station: string;
  obsFiles: string[];
  navFiles: string[];
  position: XYZ;
  positionSource: string;
}

export interface DownloadOptions {
  cacheDir: string;
  log?: Logger;
  fetcher?: Fetcher;
}

async function cached(file: string, make: () => Promise<Buffer | null>): Promise<boolean> {
  if (fs.existsSync(file) && fs.statSync(file).size > 0) return true;
  const data = await make();
  if (!data) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return true;
}

/** Download + decompress one day of base-station RINEX observations. Returns file path or null if unavailable. */
export async function getBaseObsDay(station: string, dayMs: number, o: DownloadOptions): Promise<string | null> {
  const fetcher = o.fetcher ?? ((u: string) => fetchBuffer(u, { log: o.log }));
  const urls = corsObsUrls(station, dayMs);
  const out = path.join(o.cacheDir, 'obs', urls.name);
  const ok = await cached(out, async () => {
    o.log?.(`  fetching ${urls.o}`);
    let gz = await fetcher(urls.o);
    let text: string | undefined;
    if (gz) text = Buffer.from(gunzipSync(gz)).toString('latin1');
    else {
      o.log?.(`  plain RINEX not found, trying Hatanaka-compressed file`);
      gz = await fetcher(urls.d);
      if (!gz) return null;
      text = Buffer.from(gunzipSync(gz)).toString('latin1');
      if (isCrinex(text)) text = hatanakaDecompress(text);
    }
    return Buffer.from(text, 'latin1');
  });
  return ok ? out : null;
}

export async function getBroadcastNav(dayMs: number, o: DownloadOptions): Promise<string | null> {
  const fetcher = o.fetcher ?? ((u: string) => fetchBuffer(u, { log: o.log }));
  const { url, name } = brdcUrl(dayMs);
  const out = path.join(o.cacheDir, 'nav', name);
  const ok = await cached(out, async () => {
    o.log?.(`  fetching ${url}`);
    const gz = await fetcher(url);
    return gz ? Buffer.from(gunzipSync(gz)) : null;
  });
  return ok ? out : null;
}

export async function getStationCoord(station: string, o: DownloadOptions): Promise<StationCoord | undefined> {
  const fetcher = o.fetcher ?? ((u: string) => fetchBuffer(u, { log: o.log }));
  const out = path.join(o.cacheDir, 'coord', `${station}_20.coord.txt`);
  const ok = await cached(out, () => fetcher(coordUrl(station)));
  if (!ok) return undefined;
  return parseCoordFile(fs.readFileSync(out, 'utf8'));
}

/**
 * Get everything needed from a station for the given UTC days. Returns undefined if the
 * station lacks observation data for any requested day.
 */
export async function fetchBaseData(station: string, days: number[], o: DownloadOptions): Promise<BaseData | undefined> {
  const obsFiles: string[] = [];
  for (const d of days) {
    const f = await getBaseObsDay(station, d, o);
    if (!f) { o.log?.(`  ${station.toUpperCase()}: no observation file for ${new Date(d).toISOString().slice(0, 10)}`); return undefined; }
    obsFiles.push(f);
  }
  const mid = days[Math.floor(days.length / 2)] + 43200000;
  let position: XYZ | undefined;
  let positionSource = '';
  const coord = await getStationCoord(station, o);
  if (coord) { position = coordAtEpoch(coord, mid); positionSource = coord.source; }
  else {
    const info = scanRinexObs(fs.readFileSync(obsFiles[0], 'latin1'));
    if (info.approxXyz) { position = info.approxXyz; positionSource = 'RINEX header approximate position'; }
  }
  if (!position) { o.log?.(`  ${station.toUpperCase()}: no usable coordinates`); return undefined; }
  const navFiles: string[] = [];
  for (const d of days) {
    const n = await getBroadcastNav(d, o);
    if (n) navFiles.push(n); else o.log?.(`  warning: no broadcast ephemeris for ${new Date(d).toISOString().slice(0, 10)}`);
  }
  if (!navFiles.length) { o.log?.('  no broadcast ephemeris available'); return undefined; }
  return { station, obsFiles, navFiles, position, positionSource };
}
