const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('scanApi', {
  openImages: () => ipcRenderer.invoke('open-images'),
  listScanners: () => ipcRenderer.invoke('list-scanners'),
  scanImage: (opts) => ipcRenderer.invoke('scan-image', opts),
  getMemory: () => ipcRenderer.invoke('get-memory'),
  cancelScan: () => ipcRenderer.invoke('cancel-scan'),
  chooseSavePath: (defaultName) => ipcRenderer.invoke('choose-save-path', defaultName),
  writeFile: (filePath, bytes) => ipcRenderer.invoke('write-file', filePath, bytes),
  copyImage: (bytes) => ipcRenderer.invoke('copy-image', bytes),
  copyText: (text) => ipcRenderer.invoke('copy-text', text),
  saveText: (defaultName, text) => ipcRenderer.invoke('save-text', defaultName, text),
  showInFolder: (filePath) => ipcRenderer.invoke('show-in-folder', filePath),
});
