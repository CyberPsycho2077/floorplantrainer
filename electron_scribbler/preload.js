const { contextBridge, ipcRenderer } = require('electron');

function toFileUrl(p) {
  // Ensure Windows paths become valid file:// URLs
  const normalized = p.replace(/\\/g, '/');
  return encodeURI('file:///' + normalized);
}

contextBridge.exposeInMainWorld('api', {
  openImage: () => ipcRenderer.invoke('open-image'),
  openJson: () => ipcRenderer.invoke('open-json'),
  rendererReady: (info) => ipcRenderer.send('renderer-ready', info),
  savePng: (dataUrl, defaultName, extraFiles) =>
    ipcRenderer.invoke('save-png', { dataUrl, defaultName, extraFiles }),
  openRun: () => ipcRenderer.invoke('open-run'),
  readRun: (runDir) => ipcRenderer.invoke('read-run', { runDir }),
  runMvp: (opts) => ipcRenderer.invoke('run-mvp', opts || {}),
  saveJson: (jsonText, defaultName, defaultDir) =>
    ipcRenderer.invoke('save-json', { jsonText, defaultName, defaultDir }),
  saveBytes: (bytesBase64, defaultName, filters) =>
    ipcRenderer.invoke('save-bytes', { bytesBase64, defaultName, filters }),
  toFileUrl,
});
