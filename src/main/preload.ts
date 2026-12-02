import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('ppk', {
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  pickRover: () => ipcRenderer.invoke('pick-rover'),
  openPath: (p: string) => ipcRenderer.invoke('open-path', p),
  lastResult: () => ipcRenderer.invoke('last-result'),
  run: (cfg: unknown) => ipcRenderer.invoke('run', cfg),
  onLog: (cb: (m: string) => void) => ipcRenderer.on('log', (_e, m) => cb(m)),
  onProgress: (cb: (p: unknown) => void) => ipcRenderer.on('progress', (_e, p) => cb(p)),
});
