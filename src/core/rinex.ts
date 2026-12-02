import { XYZ } from './geo';

export interface RinexObsInfo {
  version: number;
  approxXyz?: XYZ;
  interval?: number;
  firstEpochMs?: number; // time system of the file (GPST for CORS), as UTC-calendar ms
  lastEpochMs?: number;
}

/** Quick scan of a RINEX 2/3 observation file's header (and last epoch for v2). */
export function scanRinexObs(text: string): RinexObsInfo {
  const lines = text.split(/\r?\n/);
  const info: RinexObsInfo = { version: parseFloat(lines[0].slice(0, 9)) || 0 };
  let i = 0;
  for (; i < lines.length; i++) {
    const l = lines[i];
    if (l.includes('APPROX POSITION XYZ')) {
      const [x, y, z] = [l.slice(0, 14), l.slice(14, 28), l.slice(28, 42)].map(Number);
      if (x || y || z) info.approxXyz = { x, y, z };
    } else if (l.includes('INTERVAL')) info.interval = parseFloat(l.slice(0, 10));
    else if (l.includes('TIME OF FIRST OBS')) {
      const p = l.slice(0, 43).trim().split(/\s+/).map(Number);
      info.firstEpochMs = Date.UTC(p[0], p[1] - 1, p[2], p[3], p[4], Math.floor(p[5])) + Math.round((p[5] % 1) * 1000);
    } else if (l.includes('END OF HEADER')) { i++; break; }
  }
  if (info.version < 3) {
    const re = /^ (\d\d) +(\d+) +(\d+) +(\d+) +(\d+) +([\d.]+)  ([0-6])/;
    for (let j = lines.length - 1; j > i; j--) {
      const m = re.exec(lines[j]);
      if (m && m[7] === '0') {
        let yr = +m[1]; yr += yr < 80 ? 2000 : 1900;
        info.lastEpochMs = Date.UTC(yr, +m[2] - 1, +m[3], +m[4], +m[5], Math.floor(+m[6])) + Math.round((+m[6] % 1) * 1000);
        break;
      }
    }
  }
  return info;
}
