const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('scanApi', {
  /** single 이 true 면 한 장만 고를 수 있다 */
  openImages: (single) => ipcRenderer.invoke('open-images', !!single),
  /** 클립보드의 이미지. 없으면 null */
  readClipboardImage: () => ipcRenderer.invoke('read-clipboard-image'),
  /** http(s) 주소의 이미지를 내려받는다 */
  fetchImage: (url) => ipcRenderer.invoke('fetch-image', url),
  listScanners: () => ipcRenderer.invoke('list-scanners'),
  scanImage: (opts) => ipcRenderer.invoke('scan-image', opts),
  /** 스캔 진행률(0~100)을 받는다. 구독을 끝내는 함수를 돌려준다 */
  onScanProgress: (callback) => {
    const listener = (event, percent) => callback(percent);
    ipcRenderer.on('scan-progress', listener);
    return () => ipcRenderer.removeListener('scan-progress', listener);
  },
  getMemory: () => ipcRenderer.invoke('get-memory'),
  cancelScan: () => ipcRenderer.invoke('cancel-scan'),
  chooseSavePath: (defaultName) => ipcRenderer.invoke('choose-save-path', defaultName),
  writeFile: (filePath, bytes) => ipcRenderer.invoke('write-file', filePath, bytes),
  copyImage: (bytes) => ipcRenderer.invoke('copy-image', bytes),
  copyText: (text) => ipcRenderer.invoke('copy-text', text),
  saveText: (defaultName, text) => ipcRenderer.invoke('save-text', defaultName, text),
  showInFolder: (filePath) => ipcRenderer.invoke('show-in-folder', filePath),
});
