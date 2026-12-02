import { applyEnu, enuBetween, LLH } from './geo';
import { PosEpoch } from './ppk';

export type QualityFilter = 'fix' | 'float' | 'any';

export interface InterpOptions {
  /** Seconds added to the image timestamp to obtain GNSS time (camera clock/shutter latency). */
  timeOffsetSec?: number;
  /** Maximum gap between bracketing PPK epochs, seconds. */
  maxGapSec?: number;
  quality?: QualityFilter;
  /** Antenna-to-camera lever arm in the body frame (metres): forward, right, down. */
  leverArm?: { forward: number; right: number; down: number };
  /** Fixed heading (deg, clockwise from north) for lever arm; if omitted, course over ground is used. */
  headingDeg?: number;
  /** Fixed local ENU antenna→camera offset (metres, down positive), e.g. from a vendor image log. */
  enuOffset?: { east: number; north: number; down: number };
}

export interface InterpResult {
  ok: boolean;
  reason?: string;
  lat?: number; lon?: number; h?: number;
  q?: number;
  sdH?: number; sdU?: number;
}

function qualityOk(q: number, f: QualityFilter): boolean {
  if (f === 'any') return true;
  if (f === 'fix') return q === 1;
  return q === 1 || q === 2;
}

/** Index of last epoch with utcMs <= t (binary search), or -1. */
function floorIndex(e: PosEpoch[], t: number): number {
  let lo = 0, hi = e.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (e[mid].utcMs <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

function lerp(a: number, b: number, f: number): number { return a + (b - a) * f; }

export function interpolateAt(epochs: PosEpoch[], imageUtcMs: number, o: InterpOptions = {}): InterpResult {
  const t = imageUtcMs + (o.timeOffsetSec ?? 0) * 1000;
  const maxGap = (o.maxGapSec ?? 1.0) * 1000;
  const filter = o.quality ?? 'float';
  if (!epochs.length) return { ok: false, reason: 'no PPK solution' };
  const i = floorIndex(epochs, t);
  let a: PosEpoch, b: PosEpoch;
  if (i >= 0 && epochs[i].utcMs === t) { a = b = epochs[i]; }
  else if (i < 0 || i >= epochs.length - 1) return { ok: false, reason: 'image time outside PPK solution span' };
  else { a = epochs[i]; b = epochs[i + 1]; }
  if (b.utcMs - a.utcMs > maxGap) return { ok: false, reason: `gap in PPK solution (${((b.utcMs - a.utcMs) / 1000).toFixed(1)} s)` };
  if (!qualityOk(a.q, filter) || !qualityOk(b.q, filter)) return { ok: false, reason: `solution quality below "${filter}" (Q=${Math.max(a.q, b.q)})` };
  const f = a === b ? 0 : (t - a.utcMs) / (b.utcMs - a.utcMs);
  let lon2 = b.lon;
  if (lon2 - a.lon > 180) lon2 -= 360; else if (lon2 - a.lon < -180) lon2 += 360;
  let pos: LLH = { lat: lerp(a.lat, b.lat, f), lon: lerp(a.lon, lon2, f), h: lerp(a.h, b.h, f) };
  if (pos.lon > 180) pos.lon -= 360; else if (pos.lon < -180) pos.lon += 360;

  const la = o.leverArm;
  if (la && (la.forward || la.right || la.down)) {
    let heading = o.headingDeg;
    if (heading === undefined && a !== b) {
      const v = enuBetween({ lat: a.lat, lon: a.lon, h: a.h }, { lat: b.lat, lon: b.lon, h: b.h });
      const dt = (b.utcMs - a.utcMs) / 1000;
      if (Math.hypot(v.e, v.n) / dt >= 0.5) heading = (Math.atan2(v.e, v.n) * 180 / Math.PI + 360) % 360;
    } else if (heading === undefined && a === b && i > 0) {
      const p = epochs[i - 1];
      const v = enuBetween({ lat: p.lat, lon: p.lon, h: p.h }, { lat: a.lat, lon: a.lon, h: a.h });
      const dt = (a.utcMs - p.utcMs) / 1000;
      if (dt > 0 && Math.hypot(v.e, v.n) / dt >= 0.5) heading = (Math.atan2(v.e, v.n) * 180 / Math.PI + 360) % 360;
    }
    let e = 0, n = 0;
    if (heading !== undefined) {
      const h = heading * Math.PI / 180;
      e = la.forward * Math.sin(h) + la.right * Math.cos(h);
      n = la.forward * Math.cos(h) - la.right * Math.sin(h);
    } else if (la.forward || la.right) {
      return { ok: false, reason: 'cannot determine heading for horizontal lever-arm (vehicle nearly stationary)' };
    }
    pos = applyEnu(pos, e, n, -la.down);
  }
  if (o.enuOffset) pos = applyEnu(pos, o.enuOffset.east, o.enuOffset.north, -o.enuOffset.down);
  const sdH = Math.max(Math.hypot(a.sdn, a.sde), Math.hypot(b.sdn, b.sde));
  return { ok: true, lat: pos.lat, lon: pos.lon, h: pos.h, q: Math.max(a.q, b.q), sdH, sdU: Math.max(a.sdu, b.sdu) };
}
