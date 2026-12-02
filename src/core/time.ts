/** Time helpers. All instants are represented as UTC epoch milliseconds unless noted. */

// [UTC date the offset took effect, GPS-UTC seconds]
const LEAP_TABLE: Array<[string, number]> = [
  ['1980-01-06', 0], ['1981-07-01', 1], ['1982-07-01', 2], ['1983-07-01', 3], ['1985-07-01', 4],
  ['1988-01-01', 5], ['1990-01-01', 6], ['1991-01-01', 7], ['1992-07-01', 8], ['1993-07-01', 9],
  ['1994-07-01', 10], ['1996-01-01', 11], ['1997-07-01', 12], ['1999-01-01', 13], ['2006-01-01', 14],
  ['2009-01-01', 15], ['2012-07-01', 16], ['2015-07-01', 17], ['2017-01-01', 18],
];

/** GPS time minus UTC (seconds) at the given UTC instant. */
export function gpsUtcOffset(utcMs: number): number {
  let off = 0;
  for (const [d, s] of LEAP_TABLE) if (utcMs >= Date.parse(d + 'T00:00:00Z')) off = s;
  return off;
}

export function utcToGpst(utcMs: number): number { return utcMs + gpsUtcOffset(utcMs) * 1000; }

/** Convert a GPS-time epoch (ms, as if it were UTC calendar) to a true UTC instant. */
export function gpstToUtc(gpstMs: number): number {
  let off = gpsUtcOffset(gpstMs);
  off = gpsUtcOffset(gpstMs - off * 1000);
  return gpstMs - off * 1000;
}

export function dayOfYear(utcMs: number): number {
  const d = new Date(utcMs);
  const start = Date.UTC(d.getUTCFullYear(), 0, 1);
  return Math.floor((utcMs - start) / 86400000) + 1;
}

export function pad(n: number, w = 2): string { return String(n).padStart(w, '0'); }

/** Parse "+HH:MM" / "-HH:MM" / "Z" into minutes, or undefined. */
export function parseOffsetMinutes(s: string | undefined | null): number | undefined {
  if (!s) return undefined;
  const m = /^\s*(?:UTC|GMT)?\s*(Z|[+-]\d{1,2}(?::?\d{2})?)\s*$/i.exec(String(s));
  if (!m) return undefined;
  if (m[1].toUpperCase() === 'Z') return 0;
  const sign = m[1][0] === '-' ? -1 : 1;
  const digits = m[1].slice(1).replace(':', '');
  const hh = digits.length <= 2 ? parseInt(digits, 10) : parseInt(digits.slice(0, digits.length - 2), 10);
  const mm = digits.length <= 2 ? 0 : parseInt(digits.slice(-2), 10);
  return sign * (hh * 60 + mm);
}

/**
 * Parse an EXIF "YYYY:MM:DD HH:MM:SS" local string plus optional subsecond string and
 * offset (minutes east of UTC) into UTC epoch ms.
 */
export function exifLocalToUtcMs(dt: string, subsec: string | number | undefined, offsetMin: number): number | undefined {
  const m = /^(\d{4})[:\-](\d{2})[:\-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(dt);
  if (!m) return undefined;
  let ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  if (subsec !== undefined && subsec !== null && String(subsec).trim() !== '') {
    const digits = String(subsec).trim().replace(/\D/g, '');
    if (digits) ms += Math.round(parseFloat('0.' + digits) * 1000);
  }
  return ms - offsetMin * 60000;
}

/** UTC days (as UTC midnight ms) covered by [startMs, endMs]. */
export function utcDaysCovered(startMs: number, endMs: number): number[] {
  const out: number[] = [];
  let d = Math.floor(startMs / 86400000) * 86400000;
  while (d <= endMs) { out.push(d); d += 86400000; }
  return out;
}

export function rtklibTime(utcMs: number, gpst = true): string {
  const t = new Date(gpst ? utcToGpst(utcMs) : utcMs);
  return `${t.getUTCFullYear()}/${pad(t.getUTCMonth() + 1)}/${pad(t.getUTCDate())} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}:${pad(t.getUTCSeconds())}`;
}
