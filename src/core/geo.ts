export const WGS84_A = 6378137.0;
export const WGS84_F = 1 / 298.257223563;
const E2 = WGS84_F * (2 - WGS84_F);
const D2R = Math.PI / 180;

export interface LLH { lat: number; lon: number; h: number }
export interface XYZ { x: number; y: number; z: number }

export function llhToEcef(p: LLH): XYZ {
  const lat = p.lat * D2R, lon = p.lon * D2R;
  const s = Math.sin(lat), c = Math.cos(lat);
  const n = WGS84_A / Math.sqrt(1 - E2 * s * s);
  return {
    x: (n + p.h) * c * Math.cos(lon),
    y: (n + p.h) * c * Math.sin(lon),
    z: (n * (1 - E2) + p.h) * s,
  };
}

export function ecefToLlh(p: XYZ): LLH {
  const lon = Math.atan2(p.y, p.x);
  const r = Math.hypot(p.x, p.y);
  let lat = Math.atan2(p.z, r * (1 - E2));
  let h = 0;
  for (let i = 0; i < 8; i++) {
    const s = Math.sin(lat);
    const n = WGS84_A / Math.sqrt(1 - E2 * s * s);
    h = r / Math.cos(lat) - n;
    lat = Math.atan2(p.z, r * (1 - (E2 * n) / (n + h)));
  }
  return { lat: lat / D2R, lon: lon / D2R, h };
}

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * D2R, dLon = (lon2 - lon1) * D2R;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * D2R) * Math.cos(lat2 * D2R) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Convert a local East/North/Up offset (metres) at a reference position to lat/lon/h. */
export function applyEnu(ref: LLH, e: number, n: number, u: number): LLH {
  const lat = ref.lat * D2R, lon = ref.lon * D2R;
  const sl = Math.sin(lat), cl = Math.cos(lat), so = Math.sin(lon), co = Math.cos(lon);
  const r = llhToEcef(ref);
  return ecefToLlh({
    x: r.x - so * e - sl * co * n + cl * co * u,
    y: r.y + co * e - sl * so * n + cl * so * u,
    z: r.z + cl * n + sl * u,
  });
}

/** ENU vector from ref to p, metres. */
export function enuBetween(ref: LLH, p: LLH): { e: number; n: number; u: number } {
  const a = llhToEcef(ref), b = llhToEcef(p);
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  const lat = ref.lat * D2R, lon = ref.lon * D2R;
  const sl = Math.sin(lat), cl = Math.cos(lat), so = Math.sin(lon), co = Math.cos(lon);
  return {
    e: -so * dx + co * dy,
    n: -sl * co * dx - sl * so * dy + cl * dz,
    u: cl * co * dx + cl * so * dy + sl * dz,
  };
}
