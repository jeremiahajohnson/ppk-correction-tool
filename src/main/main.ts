import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { runPipeline, PipelineConfig } from '../core/pipeline';

const ICON = path.join(__dirname, '..', '..', 'build', 'icon.png');
let win: BrowserWindow | null = null;
let running = false;

function createWindow() {
  win = new BrowserWindow({
    width: 1000, height: 820, title: 'PPK Image Tool', icon: ICON,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false },
  });
  win.removeMenu?.();
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  if (process.platform === 'darwin') { try { app.dock?.setIcon(ICON); } catch { /* optional */ } }
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

ipcMain.handle('pick-folder', async () => {
  const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('pick-rover', async () => {
  const r = await dialog.showOpenDialog(win!, {
    properties: ['openFile'],
    filters: [{ name: 'Rover GNSS observations', extensions: ['obs', 'rnx', 'ubx', '*'] }, { name: 'All files', extensions: ['*'] }],
  });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('open-path', (_e, p: string) => shell.openPath(p));

ipcMain.handle('run', async (_e, cfg: Omit<PipelineConfig, 'cacheDir'>) => {
  if (running) return { ok: false, error: 'A run is already in progress.' };
  running = true;
  const send = (ch: string, payload: unknown) => win?.webContents.send(ch, payload);
  try {
    const res = await runPipeline({ ...cfg, cacheDir: path.join(app.getPath('userData'), 'cache') },
      m => send('log', m), p => send('progress', p));
    try { fs.writeFileSync(path.join(app.getPath('userData'), 'last_result.json'), JSON.stringify(res)); } catch { /* optional */ }
    return { ok: true, result: res };
  } catch (e) {
    send('log', `ERROR: ${(e as Error).message}`);
    return { ok: false, error: (e as Error).message };
  } finally { running = false; }
});

ipcMain.handle('last-result', () => {
  try { return JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'last_result.json'), 'utf8')); } catch { return null; }
});
