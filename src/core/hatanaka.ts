/**
 * Hatanaka (CRINEX 1.0, RINEX 2 observation) decompressor.
 * Port of the algorithm used by RNXCMP's CRX2RNX for the version-1 format
 * (as used by NOAA CORS *.YYd.gz files).
 */

interface Arc { order: number; y: number[]; n: number }

function initArc(order: number, val: number): Arc {
  const y = new Array(order + 1).fill(0);
  y[0] = val;
  return { order, y, n: 0 };
}

function stepArc(a: Arc, delta: number): number {
  a.n = Math.min(a.n + 1, a.order);
  a.y[a.n] = delta;
  for (let j = a.n - 1; j >= 0; j--) a.y[j] += a.y[j + 1];
  return a.y[0];
}

/** Parse "k&value" (initialise) or "delta" (continue). */
function decodeNumber(tok: string, arc: Arc | undefined): { arc: Arc; value: number } | undefined {
  if (tok === '') return undefined;
  const amp = tok.indexOf('&');
  if (amp >= 0) {
    const a = initArc(parseInt(tok.slice(0, amp), 10), parseInt(tok.slice(amp + 1), 10));
    return { arc: a, value: a.y[0] };
  }
  if (!arc) throw new Error('Hatanaka: delta without initialised arc');
  const v = stepArc(arc, parseInt(tok, 10));
  return { arc, value: v };
}

function mergeText(prev: string, cur: string): string {
  const len = Math.max(prev.length, cur.length);
  let out = '';
  for (let i = 0; i < len; i++) {
    const c = i < cur.length ? cur[i] : ' ';
    const p = i < prev.length ? prev[i] : ' ';
    if (c === ' ') out += p;
    else if (c === '&') out += ' ';
    else out += c;
  }
  return out;
}

function fixed(value: number, decimals: number, width: number): string {
  // value is an integer scaled by 10^decimals
  const neg = value < 0;
  let s = String(Math.abs(value)).padStart(decimals + 1, '0');
  s = s.slice(0, s.length - decimals) + '.' + s.slice(s.length - decimals);
  if (neg) s = '-' + s;
  return s.padStart(width, ' ');
}

export function isCrinex(text: string): boolean {
  return /^\s*1\.\d\s+COMPACT RINEX FORMAT/.test(text.slice(0, 80));
}

export function hatanakaDecompress(input: string): string {
  const lines = input.split(/\r?\n/);
  if (!isCrinex(lines[0])) throw new Error('Not a CRINEX file');
  if (!lines[0].startsWith('1.')) { /* only version 1.x supported */ }
  const out: string[] = [];
  let i = 2; // skip CRINEX header lines
  let ntypes = 0;
  const typeLines: string[] = [];
  for (; i < lines.length; i++) {
    out.push(lines[i]);
    if (/# \/ TYPES OF OBSERV/.test(lines[i])) {
      if (!ntypes) ntypes = parseInt(lines[i].slice(0, 6), 10);
      typeLines.push(lines[i]);
    }
    if (/END OF HEADER/.test(lines[i])) { i++; break; }
  }
  if (!ntypes) throw new Error('Hatanaka: no observation types in header');

  let prevEpoch = '';
  let clockArc: Arc | undefined;
  const satArcs = new Map<string, Arc[]>();
  const satFlags = new Map<string, string>();

  while (i < lines.length) {
    let line = lines[i];
    if (line.trim() === '' && i >= lines.length - 1) break;
    if (line.startsWith('&')) { prevEpoch = ''; clockArc = undefined; satArcs.clear(); satFlags.clear(); }
    else if (line.startsWith('>')) { /* CRINEX 3 not supported */ throw new Error('CRINEX 3 not supported'); }
    i++;
    const merged = mergeText(prevEpoch, line);
    prevEpoch = merged;
    const nsat = parseInt(merged.slice(29, 32), 10);
    const flag = parseInt(merged.slice(28, 29), 10);
    const epochStr = merged.padEnd(32 + 3 * nsat, ' ').slice(0, 32 + 3 * nsat);
    const epochHead = ' ' + epochStr.slice(1);

    if (flag > 1) {
      // Event record: header lines copied verbatim.
      out.push(epochHead.slice(0, 32 + Math.min(nsat, 12) * 3).trimEnd());
      for (let k = 0; k < nsat && i < lines.length; k++) out.push(lines[i++]);
      continue;
    }

    // Clock offset line
    const clockTok = (lines[i++] ?? '').trim();
    let clockStr = '';
    if (clockTok) {
      const r = decodeNumber(clockTok, clockArc);
      if (r) { clockArc = r.arc; clockStr = fixed(r.value, 9, 12); }
    } else clockArc = undefined;

    const sats: string[] = [];
    for (let s = 0; s < nsat; s++) sats.push(epochStr.slice(32 + 3 * s, 35 + 3 * s));

    // Epoch line(s)
    const prefix = epochHead.slice(0, 32);
    for (let s = 0; s < Math.max(nsat, 1); s += 12) {
      const chunk = sats.slice(s, s + 12).join('');
      let l = s === 0 ? prefix + chunk : ' '.repeat(32) + chunk;
      if (s === 0 && clockStr) l = l.padEnd(68, ' ') + clockStr;
      out.push(l.trimEnd());
    }

    // Observation lines
    for (const sat of sats) {
      const dl = lines[i++] ?? '';
      let arcs = satArcs.get(sat);
      if (!arcs) { arcs = new Array(ntypes); satArcs.set(sat, arcs); }
      const vals: Array<number | undefined> = [];
      let idx = 0;
      for (let t = 0; t < ntypes; t++) {
        let sp = dl.indexOf(' ', idx);
        let tok: string;
        if (sp < 0) { tok = dl.slice(idx); idx = dl.length; }
        else { tok = dl.slice(idx, sp); idx = sp + 1; }
        const r = decodeNumber(tok, arcs[t]);
        if (r) { arcs[t] = r.arc; vals.push(r.value); } else { arcs[t] = undefined as unknown as Arc; vals.push(undefined); }
      }
      const flags = mergeText(satFlags.get(sat) ?? '', dl.slice(Math.min(idx, dl.length))).padEnd(ntypes * 2, ' ');
      satFlags.set(sat, flags);
      for (let t = 0; t < ntypes; t += 5) {
        let l = '';
        for (let k = t; k < Math.min(t + 5, ntypes); k++) {
          const v = vals[k];
          l += v === undefined ? ' '.repeat(16) : fixed(v, 3, 14) + flags[2 * k] + flags[2 * k + 1];
        }
        out.push(l.trimEnd());
      }
    }
  }
  return out.join('\n') + '\n';
}
