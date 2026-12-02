import * as fs from 'fs';
import * as path from 'path';
import { spawn } from 'child_process';
import { XYZ } from './geo';
import { gpstToUtc, rtklibTime } from './time';
import { Logger } from './net';

export interface PpkOptions {
  /** 'l1' or 'l1+l2'; defaults to l1+l2 */
  frequency?: 'l1' | 'l1+l2' | 'l1+l2+l5';
  elevationMaskDeg?: number;
  /** navsys bit mask: GPS=1, GLONASS=4, Galileo=8, QZSS=16, BeiDou=32 */
  navSys?: number;
  arMode?: 'continuous' | 'fix-and-hold' | 'instantaneous';
  glonassAr?: 'off' | 'on' | 'fix-and-hold';
  /** Extra "key=value" lines appended to the config (advanced). */
  extraConfig?: string[];
}

export function buildConf(base: XYZ, o: PpkOptions = {}): string {
  const lines = [
    'pos1-posmode       =kinematic',
    `pos1-frequency     =${o.frequency ?? 'l1+l2'}`,
    'pos1-soltype       =combined',
    `pos1-elmask        =${o.elevationMaskDeg ?? 15}`,
    'pos1-snrmask_r     =off',
    'pos1-snrmask_b     =off',
    'pos1-dynamics      =off',
    'pos1-tidecorr      =off',
    'pos1-ionoopt       =brdc',
    'pos1-tropopt       =saas',
    'pos1-sateph        =brdc',
    'pos1-exclsats      =',
    `pos1-navsys        =${o.navSys ?? 13}`,
    `pos2-armode        =${o.arMode ?? 'fix-and-hold'}`,
    `pos2-gloarmode     =${o.glonassAr ?? 'on'}`,
    'pos2-bdsarmode     =off',
    'pos2-arthres       =3',
    'pos2-arlockcnt     =0',
    'pos2-arelmask      =15',
    'pos2-arminfix      =10',
    'pos2-elmaskhold    =15',
    'pos2-aroutcnt      =20',
    'pos2-maxage        =30',
    'pos2-syncsol       =off',
    'pos2-slipthres     =0.05',
    'pos2-rejionno      =1000',
    'pos2-rejgdop       =30',
    'pos2-niter         =1',
    'pos2-baselen       =0',
    'pos2-basesig       =0',
    'out-solformat      =llh',
    'out-outhead        =on',
    'out-outopt         =on',
    'out-outvel         =off',
    'out-timesys        =gpst',
    'out-timeform       =hms',
    'out-timendec       =3',
    'out-degform        =deg',
    'out-fieldsep       =',
    'out-outsingle      =off',
    'out-maxsolstd      =0',
    'out-height         =ellipsoidal',
    'out-geoid          =internal',
    'out-solstatic      =all',
    'out-nmeaintv1      =0',
    'out-nmeaintv2      =0',
    'out-outstat        =off',
    'stats-eratio1      =100',
    'stats-eratio2      =100',
    'stats-errphase     =0.003',
    'stats-errphaseel   =0.003',
    'stats-errphasebl   =0',
    'stats-errdoppler   =1',
    'stats-snrmax       =52',
    'stats-stdbias      =30',
    'stats-stdiono      =0.03',
    'stats-stdtrop      =0.3',
    'stats-prnaccelh    =1',
    'stats-prnaccelv    =0.1',
    'stats-prnbias      =0.0001',
    'stats-prniono      =0.001',
    'stats-prntrop      =0.0001',
    'stats-prnpos       =0',
    'stats-clkstab      =5e-12',
    'ant1-postype       =llh',
    'ant1-pos1          =90',
    'ant1-pos2          =0',
    'ant1-pos3          =-6335367',
    'ant1-anttype       =',
    'ant1-antdele       =0',
    'ant1-antdeln       =0',
    'ant1-antdelu       =0',
    'ant2-postype       =xyz',
    `ant2-pos1          =${base.x.toFixed(4)}`,
    `ant2-pos2          =${base.y.toFixed(4)}`,
    `ant2-pos3          =${base.z.toFixed(4)}`,
    'ant2-anttype       =',
    'ant2-antdele       =0',
    'ant2-antdeln       =0',
    'ant2-antdelu       =0',
    'misc-timeinterp    =off',
    'misc-sbasatsel     =0',
    'misc-rnxopt1       =',
    'misc-rnxopt2       =',
    'misc-pppopt        =',
    'file-satantfile    =',
    'file-rcvantfile    =',
    'file-staposfile    =',
    'file-geoidfile     =',
    'file-ionofile      =',
    'file-dcbfile       =',
    'file-eopfile       =',
    'file-blqfile       =',
    'file-tempdir       =',
    'file-geexefile     =',
    'file-solstatfile   =',
    'file-tracefile     =',
    ...(o.extraConfig ?? []),
  ];
  return lines.join('\n') + '\n';
}

export interface PosEpoch {
  utcMs: number;
  lat: number;
  lon: number;
  h: number;
  q: number; // 1=fix 2=float 3=sbas 4=dgps 5=single
  ns: number;
  sdn: number;
  sde: number;
  sdu: number;
  ratio: number;
}

export function parsePos(text: string): PosEpoch[] {
  const out: PosEpoch[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('%')) continue;
    const t = line.trim().split(/\s+/);
    if (t.length < 15) continue;
    const dm = /^(\d{4})\/(\d{2})\/(\d{2})$/.exec(t[0]);
    const tm = /^(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)$/.exec(t[1]);
    if (!dm || !tm) continue;
    const sec = parseFloat(tm[3]);
    const gpst = Date.UTC(+dm[1], +dm[2] - 1, +dm[3], +tm[1], +tm[2], Math.floor(sec)) + Math.round((sec % 1) * 1000);
    out.push({
      utcMs: gpstToUtc(gpst),
      lat: +t[2], lon: +t[3], h: +t[4], q: +t[5], ns: +t[6],
      sdn: +t[7], sde: +t[8], sdu: +t[9],
      ratio: +t[14],
    });
  }
  return out;
}

export function summarizeQuality(epochs: PosEpoch[]): { total: number; fix: number; float: number; other: number } {
  const fix = epochs.filter(e => e.q === 1).length;
  const flt = epochs.filter(e => e.q === 2).length;
  return { total: epochs.length, fix, float: flt, other: epochs.length - fix - flt };
}

/** Find a bundled RTKLIB executable (rnx2rtkp / convbin). */
export function findTool(name: 'rnx2rtkp' | 'convbin'): string {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const env = process.env[`PPK_${name.toUpperCase()}`];
  const candidates: string[] = [];
  if (env) candidates.push(env);
  const res = (process as any).resourcesPath as string | undefined;
  if (res) candidates.push(path.join(res, 'bin', exe));
  const plat = `${process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux'}-${process.arch}`;
  const root = path.resolve(__dirname, '..', '..');
  candidates.push(path.join(root, 'resources', 'bin', plat, exe));
  for (const c of candidates) if (fs.existsSync(c)) return c;
  // PATH fallback
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    const p = path.join(dir, exe);
    if (dir && fs.existsSync(p)) return p;
  }
  throw new Error(`RTKLIB tool "${exe}" not found. Run "npm run rtklib" to build it, or set PPK_${name.toUpperCase()}.`);
}

export function run(cmd: string, args: string[], log: Logger, label: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true });
    let last = 0;
    let tail = '';
    const onData = (d: Buffer) => {
      const s = d.toString();
      tail = (tail + s).slice(-2000);
      const now = Date.now();
      if (now - last > 1500) {
        const lines = s.split(/[\r\n]+/).filter(Boolean);
        if (lines.length) { log(`  [${label}] ${lines[lines.length - 1].trim()}`); last = now; }
      }
    };
    p.stdout.on('data', onData);
    p.stderr.on('data', onData);
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolve() : reject(new Error(`${label} exited with code ${code}: ${tail.split(/[\r\n]+/).filter(Boolean).slice(-3).join(' | ')}`)));
  });
}

export interface RunPpkInput {
  roverObs: string;
  baseObs: string[];
  nav: string[];
  basePosition: XYZ;
  startUtcMs?: number;
  endUtcMs?: number;
  workDir: string;
  options?: PpkOptions;
  log: Logger;
}

export async function runPpk(inp: RunPpkInput): Promise<{ epochs: PosEpoch[]; posFile: string; confFile: string }> {
  fs.mkdirSync(inp.workDir, { recursive: true });
  const confFile = path.join(inp.workDir, 'ppk.conf');
  const posFile = path.join(inp.workDir, 'solution.pos');
  fs.writeFileSync(confFile, buildConf(inp.basePosition, inp.options));
  if (fs.existsSync(posFile)) fs.rmSync(posFile);
  const args = ['-k', confFile, '-o', posFile];
  if (inp.startUtcMs !== undefined) { const [d, t] = rtklibTime(inp.startUtcMs).split(' '); args.push('-ts', d, t); }
  if (inp.endUtcMs !== undefined) { const [d, t] = rtklibTime(inp.endUtcMs).split(' '); args.push('-te', d, t); }
  args.push(inp.roverObs, ...inp.baseObs, ...inp.nav);
  const bin = findTool('rnx2rtkp');
  inp.log(`Running rnx2rtkp (${path.basename(bin)})…`);
  await run(bin, args, inp.log, 'rnx2rtkp');
  if (!fs.existsSync(posFile)) throw new Error('rnx2rtkp produced no solution file');
  const posText = fs.readFileSync(posFile, 'utf8');
  const ver = /^%\s*program\s*:\s*(.+)$/m.exec(posText)?.[1]?.trim();
  if (ver) inp.log(`Engine: ${ver} (RTKLIB demo5 fork, based on RTKLIB 2.4.3)`);
  const epochs = parsePos(posText);
  return { epochs, posFile, confFile };
}

/** Convert a u-blox UBX log to RINEX 3 observations using convbin. */
export async function convertUbx(ubx: string, outDir: string, log: Logger): Promise<string> {
  fs.mkdirSync(outDir, { recursive: true });
  const out = path.join(outDir, 'rover.obs');
  log('Converting UBX to RINEX…');
  await run(findTool('convbin'), ['-r', 'ubx', '-v', '3.04', '-os', '-od', '-o', out, ubx], log, 'convbin');
  if (!fs.existsSync(out)) throw new Error('convbin produced no observation file');
  return out;
}
