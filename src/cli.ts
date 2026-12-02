import * as path from 'path';
import * as os from 'os';
import { runPipeline, PipelineConfig } from './core/pipeline';

// Minimal headless runner: node dist/cli.js <imageDir> <roverFile> [--out dir (default: <imageDir>_ppk_corrected; originals are never modified)] [--station id] [--offset sec] [--tz hours]
async function main() {
  const a = process.argv.slice(2);
  const pos = a.filter((x, i) => !x.startsWith('--') && !(i > 0 && a[i - 1].startsWith('--')));
  const opt = (k: string) => { const i = a.indexOf('--' + k); return i >= 0 ? a[i + 1] : undefined; };
  if (pos.length < 2) { console.error('usage: cli <imageDir> <roverFile> [--out dir (default: <imageDir>_ppk_corrected; originals are never modified)] [--station id] [--offset sec] [--tz hours] [--quality fix|float|any]'); process.exit(2); }
  const cfg: PipelineConfig = {
    imageDir: path.resolve(pos[0]), roverFile: path.resolve(pos[1]),
    cacheDir: opt('cache') ?? path.join(os.homedir(), '.ppk-image-tool'),
    outputDir: opt('out'), baseStation: opt('station'),
    assumedUtcOffsetMin: opt('tz') !== undefined ? parseFloat(opt('tz')!) * 60 : undefined,
    interp: { timeOffsetSec: parseFloat(opt('offset') ?? '0'), quality: (opt('quality') as any) ?? 'float' },
  };
  const res = await runPipeline(cfg, m => console.log(m));
  console.log(`corrected ${res.corrected}/${res.images.length}`);
}
main().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
