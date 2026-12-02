// Builds rnx2rtkp and convbin from the RTKLIB demo5 fork for the current platform/arch
// into resources/bin/<os>-<arch>/. Requires git, make and a C compiler (gcc/clang; MSYS2 MinGW on Windows).
const { execFileSync } = require('child_process');
const fs = require('fs'), path = require('path');

const root = path.join(__dirname, '..');
const vendor = path.join(root, 'vendor', 'rtklib-demo5');
const REPO = 'https://github.com/rtklibexplorer/RTKLIB.git';
const REF = process.env.RTKLIB_REF || 'master';
const plat = process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux';
const outDir = path.join(root, 'resources', 'bin', `${plat}-${process.arch}`);
const exe = n => (plat === 'win' ? n + '.exe' : n);
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });

if (!fs.existsSync(vendor)) {
  fs.mkdirSync(path.dirname(vendor), { recursive: true });
  run('git', ['clone', '--depth', '1', '--branch', REF, REPO, vendor]);
}
fs.mkdirSync(outDir, { recursive: true });
const make = plat === 'win' && process.env.MAKE ? process.env.MAKE : 'make';
const libs = plat === 'win' ? '-lm -lws2_32 -lwinmm' : '-lm';
for (const tool of ['rnx2rtkp', 'convbin']) {
  const dir = path.join(vendor, 'app', 'consapp', tool, 'gcc');
  run(make, ['clean'], dir);
  // The upstream makefile links -lgfortran, which is unnecessary here; override the link libraries.
  run(make, [`LDLIBS=${libs}`, '-j4'], dir);
  fs.copyFileSync(path.join(dir, exe(tool)), path.join(outDir, exe(tool)));
  if (plat !== 'win') fs.chmodSync(path.join(outDir, exe(tool)), 0o755);
}
console.log('RTKLIB tools installed to', outDir);
