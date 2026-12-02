import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import exifr from 'exifr';
import { ecefToLlh, enuBetween, applyEnu, haversineKm, llhToEcef } from '../src/core/geo';
import { dayOfYear, exifLocalToUtcMs, gpsUtcOffset, gpstToUtc, parseOffsetMinutes, utcDaysCovered, utcToGpst } from '../src/core/time';
import { parseNcnKml, rankStations } from '../src/core/stations';
import { interpolateAt } from '../src/core/interpolate';
import { buildConf, parsePos } from '../src/core/ppk';
import { corsObsUrls, brdcUrl, parseCoordFile, coordAtEpoch } from '../src/core/download';
import { resolveCaptureTime, writeGpsToJpeg } from '../src/core/exif';

describe('geo', () => {
  it('round-trips LLH/ECEF and ENU', () => {
    const p = { lat: 38.9, lon: -77.03, h: 120 };
    const q = ecefToLlh(llhToEcef(p));
    expect(q.lat).toBeCloseTo(p.lat, 9); expect(q.lon).toBeCloseTo(p.lon, 9); expect(q.h).toBeCloseTo(p.h, 4);
    const moved = applyEnu(p, 10, -5, 2);
    const d = enuBetween(p, moved);
    expect(d.e).toBeCloseTo(10, 4); expect(d.n).toBeCloseTo(-5, 4); expect(d.u).toBeCloseTo(2, 4);
  });
  it('haversine', () => { expect(haversineKm(0, 0, 0, 1)).toBeCloseTo(111.19, 1); });
});

describe('time', () => {
  it('leap seconds', () => {
    expect(gpsUtcOffset(Date.UTC(2025, 3, 10))).toBe(18);
    expect(gpsUtcOffset(Date.UTC(2016, 0, 1))).toBe(17);
    const u = Date.UTC(2025, 3, 10, 12, 0, 0);
    expect(utcToGpst(u)).toBe(u + 18000);
    expect(gpstToUtc(utcToGpst(u))).toBe(u);
  });
  it('day of year and day coverage', () => {
    expect(dayOfYear(Date.UTC(2024, 11, 31))).toBe(366);
    expect(dayOfYear(Date.UTC(2025, 3, 10))).toBe(100);
    expect(utcDaysCovered(Date.UTC(2025, 0, 1, 23, 59), Date.UTC(2025, 0, 2, 0, 1))).toHaveLength(2);
  });
  it('parses offsets and EXIF local time', () => {
    expect(parseOffsetMinutes('-07:00')).toBe(-420);
    expect(parseOffsetMinutes('+05:30')).toBe(330);
    expect(parseOffsetMinutes('Z')).toBe(0);
    expect(parseOffsetMinutes('junk')).toBeUndefined();
    const ms = exifLocalToUtcMs('2025:04:10 08:15:30', '250', -420)!;
    expect(new Date(ms).toISOString()).toBe('2025-04-10T15:15:30.250Z');
  });
  it('prefers GPS time stamps over local time', () => {
    const r = resolveCaptureTime({ GPSDateStamp: '2025:04:10', GPSTimeStamp: [15, 15, 30], DateTimeOriginal: '2025:04:10 01:00:00' }, 0);
    expect(new Date(r.utcMs!).toISOString()).toBe('2025-04-10T15:15:30.000Z');
    expect(r.source).toBe('gps');
    expect(resolveCaptureTime({ DateTimeOriginal: '2025:04:10 08:00:00' }, -420).source).toBe('exif+assumed-offset');
  });
});

const kml = (name: string, lon: number, lat: number, style: string, first: string, last: string, rate = '30s') =>
  `<Placemark><name>${name}</name><Point><coordinates>${lon},${lat},10</coordinates></Point><description><![CDATA[
  <p><strong>Last Data Available at NGS</strong>: <span style="x">${last} (2026:335)</span></p>
  <p><strong>First Data Available at NGS</strong>: ${first} (2021:034)</p>
  <p><strong>Constellations:</strong> GPS+GLO</p><p><strong>Current Sampling Rate:</strong> ${rate}</p>]]></description><styleUrl>#msn_${style}</styleUrl></Placemark>`;

describe('stations', () => {
  const list = parseNcnKml([
    kml('NEAR', -100.0, 40.0, 'GNSS10day', '2010-01-01', '2026-12-01'),
    kml('DEAD', -100.01, 40.0, 'Decommissioned', '2010-01-01', '2020-01-01'),
    kml('NEW1', -100.02, 40.0, 'GNSS10day', '2026-01-01', '2026-12-01'),
    kml('SLOW', -100.03, 40.0, 'GNSS10day', '2010-01-01', '2026-12-01', '120s'),
    kml('FAR', -99.0, 40.0, 'GNSS10day', '2010-01-01', '2026-12-01'),
  ].join(''));
  it('parses KML', () => {
    expect(list).toHaveLength(5);
    expect(list[0]).toMatchObject({ id: 'near', lat: 40, lon: -100, status: 'GNSS10day', sampleSec: 30 });
    expect(list[0].firstData).toBe(Date.UTC(2010, 0, 1));
  });
  it('ranks by distance, filtering unusable stations', () => {
    const t = Date.UTC(2025, 3, 10, 12);
    const r = rankStations(list, 40.0, -100.005, { startMs: t, endMs: t + 3600e3 });
    expect(r.map(s => s.id)).toEqual(['near', 'far']);
    expect(r[0].distanceKm).toBeLessThan(1);
    expect(rankStations(list, 40, -100, { startMs: t, endMs: t, maxDistanceKm: 5 }).map(s => s.id)).toEqual(['near']);
  });
});

describe('download helpers', () => {
  it('builds CORS and BRDC URLs', () => {
    expect(corsObsUrls('p041', Date.UTC(2025, 3, 10)).o).toBe('https://noaa-cors-pds.s3.amazonaws.com/rinex/2025/100/p041/p0411000.25o.gz');
    expect(brdcUrl(Date.UTC(2025, 3, 10)).url).toContain('/2025/100/BRDC00IGS_R_20251000000_01D_MN.rnx.gz');
  });
  it('parses NGS coordinate sheet and propagates velocity', () => {
    const txt = `| ITRF2020 POSITION (EPOCH 2020.0)  |\n|     X =  -3776808.398 m     latitude    =  52 |\n|     Y =   -744083.809 m     longitude   = 168 |\n|     Z =   5068727.939 m     ellipsoid height =  192.814   m |\n| ITRF2020 VELOCITY |\n|     VX =  -0.0180 m/yr      northward =  -0.0194 m/yr |\n|     VY =   0.0057 m/yr  |\n|     VZ =  -0.0102 m/yr  |`;
    const c = parseCoordFile(txt)!;
    expect(c.xyz.x).toBeCloseTo(-3776808.398, 3);
    expect(c.vel!.x).toBeCloseTo(-0.018, 4);
    const p = coordAtEpoch(c, Date.UTC(2025, 0, 1));
    expect(p.x).toBeCloseTo(-3776808.398 - 0.018 * 5, 2);
  });
});

describe('ppk', () => {
  it('parses .pos output into UTC epochs', () => {
    const pos = `% GPST latitude(deg) longitude(deg) height(m) Q ns sdn(m) sde(m) sdu(m) sdne(m) sdeu(m) sdun(m) age(s) ratio
2025/04/10 15:00:18.000   31.730031476 -111.071362344   928.9193   2  12   0.0100   0.0100   0.0200  0.0 0.0 0.0   0.0    1.5
2025/04/10 15:00:18.500   31.730031476 -111.071362344   928.9193   1  12   0.0100   0.0100   0.0200  0.0 0.0 0.0   0.0   10.5`;
    const e = parsePos(pos);
    expect(e).toHaveLength(2);
    expect(new Date(e[0].utcMs).toISOString()).toBe('2025-04-10T15:00:00.000Z');
    expect(e[1]).toMatchObject({ q: 1, ns: 12, ratio: 10.5 });
  });
  it('writes the base position into the config', () => {
    const c = buildConf({ x: 1.5, y: 2.5, z: 3.5 });
    expect(c).toMatch(/ant2-pos1\s+=1.5000/);
    expect(c).toMatch(/pos1-posmode\s+=kinematic/);
  });
});

describe('interpolate', () => {
  const t0 = Date.UTC(2025, 3, 10, 12);
  const mk = (s: number, lat: number, lon: number, h: number, q = 1) => ({ utcMs: t0 + s * 1000, lat, lon, h, q, ns: 10, sdn: 0.01, sde: 0.01, sdu: 0.02, ratio: 5 });
  const ep = [mk(0, 40, -100, 100), mk(1, 40.0001, -100, 102), mk(2, 40.0002, -100, 104, 2), mk(10, 40.001, -100, 110)];
  it('interpolates linearly', () => {
    const r = interpolateAt(ep, t0 + 500);
    expect(r.ok).toBe(true); expect(r.lat).toBeCloseTo(40.00005, 9); expect(r.h).toBeCloseTo(101, 6);
  });
  it('applies the time offset', () => {
    expect(interpolateAt(ep, t0, { timeOffsetSec: 0.5 }).h).toBeCloseTo(101, 6);
  });
  it('rejects gaps, out-of-range times and bad quality', () => {
    expect(interpolateAt(ep, t0 + 5000).reason).toMatch(/gap/);
    expect(interpolateAt(ep, t0 - 1).reason).toMatch(/outside/);
    expect(interpolateAt(ep, t0 + 20000).reason).toMatch(/outside/);
    expect(interpolateAt(ep, t0 + 1500, { quality: 'fix' }).ok).toBe(false);
    expect(interpolateAt(ep, t0 + 1500, { quality: 'float' }).q).toBe(2);
  });
  it('exact epoch hit and lever arm along course', () => {
    expect(interpolateAt(ep, t0 + 1000).h).toBeCloseTo(102, 6);
    // moving north: camera 1 m behind the antenna, 0.5 m below
    const r = interpolateAt(ep, t0 + 500, { leverArm: { forward: -1, right: 0, down: 0.5 } });
    const d = enuBetween({ lat: 40.00005, lon: -100, h: 101 }, { lat: r.lat!, lon: r.lon!, h: r.h! });
    expect(d.n).toBeCloseTo(-1, 3); expect(d.u).toBeCloseTo(-0.5, 3);
  });
  it('handles antimeridian', () => {
    const e2 = [mk(0, 0, 179.9999, 0), mk(1, 0, -179.9999, 0)];
    expect(Math.abs(interpolateAt(e2, t0 + 500).lon!)).toBeCloseTo(180, 6);
  });
});

describe('exif writer', () => {
  it('writes GPS into a JPEG and reads it back', async () => {
    const tiny = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k=', 'base64');
    const out = writeGpsToJpeg(tiny, { lat: -33.8568, lon: 151.2153, alt: -12.345 });
    const f = path.join(os.tmpdir(), `ppk-test-${process.pid}.jpg`);
    fs.writeFileSync(f, out);
    const t: any = await exifr.parse(f, { gps: true, translateValues: false });
    fs.rmSync(f);
    expect(t.latitude).toBeCloseTo(-33.8568, 6); expect(t.longitude).toBeCloseTo(151.2153, 6);
    expect(t.GPSAltitude).toBeCloseTo(12.345, 3); expect(Number(t.GPSAltitudeRef[0] ?? t.GPSAltitudeRef)).toBe(1);
  });
});

import { classifyImage, countClasses, DEFAULT_THRESHOLDS } from '../src/core/classify';
describe('accuracy classification', () => {
  it('maps results to good/bad/failed', () => {
    expect(classifyImage({ status: 'corrected', q: 1, sdH: 0.02 })).toBe('good');
    expect(classifyImage({ status: 'corrected', q: 1, sdH: 0.5 })).toBe('bad');
    expect(classifyImage({ status: 'corrected', q: 2, sdH: 0.02 })).toBe('bad');
    expect(classifyImage({ status: 'corrected', q: 2, sdH: 0.02 }, { goodMaxSdH: 0.1, requireFix: false })).toBe('good');
    expect(classifyImage({ status: 'corrected', q: 1 })).toBe('bad');
    expect(classifyImage({ status: 'skipped' })).toBe('failed');
    expect(classifyImage({ status: 'error' })).toBe('failed');
  });
  it('counts and honours thresholds', () => {
    const rs = [{ status: 'corrected', q: 1, sdH: 0.05 }, { status: 'corrected', q: 1, sdH: 0.2 }, { status: 'skipped' }];
    expect(countClasses(rs)).toEqual({ good: 1, bad: 1, failed: 1 });
    expect(countClasses(rs, { ...DEFAULT_THRESHOLDS, goodMaxSdH: 0.3 })).toEqual({ good: 2, bad: 0, failed: 1 });
  });
});
