const fs = require('fs'), path = require('path');
const src = path.join(__dirname, '..', 'src', 'renderer'), dst = path.join(__dirname, '..', 'dist', 'renderer');
fs.mkdirSync(dst, { recursive: true });
for (const f of fs.readdirSync(src)) if (!f.endsWith('.ts')) fs.copyFileSync(path.join(src, f), path.join(dst, f));
