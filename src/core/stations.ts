import { unzipSync, strFromU8 } from 'fflate';
import { haversineKm } from './geo';
import { fetchBuffer, Logger } from './net';
import * as fs from 'fs';
import * as path from 'path';

export const NCN_KMZ_URL = 'https://geodesy.noaa.gov/CORS/data/kmz/NOAA_CORS_Network.kmz';

export interface Station {
  id: string;          // lower-case 4-char ID
  lat: number;
  lon: number;
  h: number;
  status: string;      // KML style, e.g. GNSS10day, Decommissioned
  firstData?: number;  // UTC ms (midnight)
  lastData?: number;
  constellations: string;
  sampleSec?: number;
  receiver?: string;
}

export interface RankedStation extends Station { distanceKm: number }

function parseDay(s: string | undefined): number | undefined {
  const m = s && /(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : undefined;
}

/** Parse the NCN KML (text) into stations. */
export function parseNcnKml(kml: string): Station[] {
  const out: Station[] = [];
  const re = /<Placemark><name>([^<]+)<\/name><Point><coordinates>([^<]+)<\/coordinates>[\s\S]*?<\/Placemark>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(kml))) {
    const block = m[0];
    const [lon, lat, h] = m[2].split(',').map(Number);
    if (!isFinite(lat) || !isFinite(lon)) continue;
    const field = (label: string) => {
      const r = new RegExp(`${label}[^<]*</strong>:?\\s*(?:<span[^>]*>)?([^<]*)`).exec(block);
      return r ? r[1].trim() : undefined;
    };
    const style = /<styleUrl>#msn_([^<]+)<\/styleUrl>/.exec(block)?.[1] ?? '';
    const rate = field('Current Sampling Rate');
    out.push({
      id: m[1].trim().toLowerCase(),
      lat, lon, h: h || 0,
      status: style,
      firstData: parseDay(field('First Data Available at NGS')),
      lastData: parseDay(field('Last Data Available at NGS')),
      constellations: field('Constellations') ?? '',
      sampleSec: rate ? parseFloat(rate) : undefined,
      receiver: field('Current Receiver'),
    });
  }
  return out;
}

export function parseNcnKmz(buf: Uint8Array): Station[] {
  const files = unzipSync(buf);
  const name = Object.keys(files).find(n => n.toLowerCase().endsWith('.kml'));
  if (!name) throw new Error('No KML found inside NCN KMZ');
  return parseNcnKml(strFromU8(files[name]));
}

/** Load station list, using a cache file (refreshed if >7 days old) and a bundled fallback. */
export async function loadStations(cacheDir: string, log: Logger = () => {}, fallbackFile?: string): Promise<Station[]> {
  const cache = path.join(cacheDir, 'ncn-stations.json');
  try {
    const st = fs.statSync(cache);
    if (Date.now() - st.mtimeMs < 7 * 86400000) return JSON.parse(fs.readFileSync(cache, 'utf8'));
  } catch { /* no cache */ }
  try {
    log('Downloading NOAA CORS station list…');
    const buf = await fetchBuffer(NCN_KMZ_URL, { log });
    if (!buf) throw new Error('station list not found');
    const list = parseNcnKmz(buf);
    if (list.length < 100) throw new Error(`station list looks incomplete (${list.length})`);
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(cache, JSON.stringify(list));
    log(`Loaded ${list.length} stations.`);
    return list;
  } catch (e) {
    log(`Station list download failed (${(e as Error).message}); trying cached/bundled copy.`);
    for (const f of [cache, fallbackFile]) {
      if (f && fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
    }
    throw e;
  }
}

export interface RankOptions {
  /** UTC ms instants (e.g. flight start/end); station must have data on each covered day. */
  startMs: number;
  endMs: number;
  maxDistanceKm?: number;
  limit?: number;
  allowSingleFreqOnly?: boolean;
}

/** Rank usable stations by distance to (lat, lon). */
export function rankStations(stations: Station[], lat: number, lon: number, o: RankOptions): RankedStation[] {
  const day0 = Math.floor(o.startMs / 86400000) * 86400000;
  const day1 = Math.floor(o.endMs / 86400000) * 86400000;
  const ranked = stations
    .filter(s => !/Decommissioned|NonOperational/i.test(s.status))
    .filter(s => s.firstData === undefined || s.firstData <= day0)
    .filter(s => s.lastData === undefined || s.lastData >= day1)
    .filter(s => s.sampleSec === undefined || s.sampleSec <= 30)
    .map(s => ({ ...s, distanceKm: haversineKm(lat, lon, s.lat, s.lon) }))
    .filter(s => o.maxDistanceKm === undefined || s.distanceKm <= o.maxDistanceKm)
    .sort((a, b) => a.distanceKm - b.distanceKm);
  return ranked.slice(0, o.limit ?? 10);
}
