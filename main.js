const { app, BrowserWindow, ipcMain, dialog, Menu, clipboard, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');

const scanner = require('./scanner');
const referenceImage = require('./reference-image');

const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'bmp', 'tif', 'tiff', 'webp'];

let approvedSavePath = null;

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: '스캔 이미지 합치기',
    icon: path.join(__dirname, 'assets', 'icon.ico'),
    backgroundColor: '#0a0a0a',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  return win;
}

ipcMain.handle('open-images', async (event, single) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showOpenDialog(win, {
    title: single ? '이미지 열기' : '스캔한 이미지 선택',
    properties: single ? ['openFile'] : ['openFile', 'multiSelections'],
    filters: [
      { name: '이미지', extensions: IMAGE_EXTENSIONS },
      { name: '모든 파일', extensions: ['*'] },
    ],
  });
  if (result.canceled) return [];
  return Promise.all(
    result.filePaths.map(async (filePath) => ({
      name: path.basename(filePath),
      data: new Uint8Array(await fs.promises.readFile(filePath)),
    }))
  );
});

ipcMain.handle('read-clipboard-image', () => referenceImage.readClipboardImage(IMAGE_EXTENSIONS));
ipcMain.handle('fetch-image', (event, url) => referenceImage.fetchImage(url));

ipcMain.handle('list-scanners', () => scanner.listScanners());
ipcMain.handle('scan-image', (event, opts) =>
  scanner.scan(opts || {}, (percent) => {
    if (!event.sender.isDestroyed()) event.sender.send('scan-progress', percent);
  })
);
// 앱 전체(메인+렌더러+GPU 등 모든 프로세스)의 메모리 사용량(바이트)
ipcMain.handle('get-memory', () => {
  let total = 0;
  for (const m of app.getAppMetrics()) {
    const kb = m.memory.privateBytes || m.memory.workingSetSize || 0;
    total += kb * 1024;
  }
  return total;
});
ipcMain.handle('cancel-scan', () => scanner.cancelScan());

ipcMain.handle('choose-save-path', async (event, defaultName) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showSaveDialog(win, {
    title: '이미지 저장',
    defaultPath: defaultName || '합친이미지.png',
    filters: [
      { name: 'PNG 이미지 (무손실)', extensions: ['png'] },
      { name: 'JPEG 이미지', extensions: ['jpg', 'jpeg'] },
    ],
  });
  if (result.canceled || !result.filePath) return null;
  approvedSavePath = result.filePath;
  return result.filePath;
});

ipcMain.handle('write-file', async (event, filePath, bytes) => {
  if (!approvedSavePath || filePath !== approvedSavePath) {
    throw new Error('허용되지 않은 저장 경로입니다.');
  }
  await fs.promises.writeFile(filePath, Buffer.from(bytes));
  return true;
});

ipcMain.handle('copy-image', (event, bytes) => {
  const image = nativeImage.createFromBuffer(Buffer.from(bytes));
  if (image.isEmpty()) throw new Error('이미지를 클립보드 형식으로 변환하지 못했습니다.');
  clipboard.writeImage(image);
  return true;
});

ipcMain.handle('copy-text', (event, text) => {
  clipboard.writeText(String(text));
  return true;
});

// 로그 저장: 이미지 저장 경로(approvedSavePath)와 별개로, 이 대화상자에서 고른 경로에만 텍스트를 쓴다
ipcMain.handle('save-text', async (event, defaultName, text) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showSaveDialog(win, {
    title: '로그 저장',
    defaultPath: defaultName || '로그.txt',
    filters: [{ name: '텍스트 파일', extensions: ['txt'] }],
  });
  if (result.canceled || !result.filePath) return null;
  await fs.promises.writeFile(result.filePath, String(text), 'utf8');
  return result.filePath;
});

ipcMain.handle('show-in-folder', (event, filePath) => {
  if (filePath === approvedSavePath) require('electron').shell.showItemInFolder(filePath);
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
