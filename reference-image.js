// 색보정의 기준 이미지를 클립보드나 URL 에서 읽는다 (메인 프로세스 전용. 화면은 CSP 때문에 외부에 접속할 수 없다)
const { clipboard, net } = require('electron');
const fs = require('fs');
const path = require('path');

const MAX_BYTES = 50 * 1024 * 1024;
const TIMEOUT_MS = 30000;

/** 클립보드의 이미지. 탐색기에서 복사한 이미지 파일도 읽는다. 없으면 null */
async function readClipboardImage(extensions) {
  const image = clipboard.readImage();
  if (!image.isEmpty()) return { name: '클립보드 이미지.png', data: new Uint8Array(image.toPNG()) };
  if (process.platform !== 'win32') return null;
  const filePath = clipboard.readBuffer('FileNameW').toString('utf16le').split('\0')[0];
  if (!filePath || !extensions.includes(path.extname(filePath).slice(1).toLowerCase())) return null;
  return { name: path.basename(filePath), data: new Uint8Array(await fs.promises.readFile(filePath)) };
}

function nameFromUrl(url) {
  const last = url.pathname.split('/').pop();
  try {
    return decodeURIComponent(last) || url.hostname;
  } catch {
    return last;
  }
}

/** http(s) 주소의 이미지를 내려받는다. 실제로 이미지인지는 화면에서 디코딩할 때 확인한다 */
async function fetchImage(address) {
  let url;
  try {
    url = new URL(String(address).trim());
  } catch {
    throw new Error('올바른 URL이 아닙니다.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('http 또는 https 주소만 쓸 수 있습니다.');

  const tooBig = () => new Error(`파일이 너무 큽니다. (최대 ${MAX_BYTES / 1024 / 1024}MB)`);
  const abort = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    abort.abort();
  }, TIMEOUT_MS);
  try {
    const res = await net.fetch(url.href, { signal: abort.signal, credentials: 'omit' });
    if (!res.ok) throw new Error(`서버가 오류를 돌려줬습니다. (HTTP ${res.status})`);
    if (/^text\/html/i.test(res.headers.get('content-type') || '')) {
      throw new Error('이미지가 아니라 웹 페이지 주소입니다. 이미지 자체의 주소를 넣어 주세요.');
    }
    if (Number(res.headers.get('content-length')) > MAX_BYTES) throw tooBig();
    const chunks = [];
    let size = 0;
    const reader = res.body ? res.body.getReader() : null;
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) throw tooBig();
      chunks.push(value);
    }
    return { name: nameFromUrl(url), data: new Uint8Array(Buffer.concat(chunks)) };
  } catch (e) {
    if (timedOut) throw new Error('응답이 너무 늦어 중단했습니다.');
    if (/net::ERR_/.test(e.message)) throw new Error(`주소에 접속할 수 없습니다. (${e.message})`);
    throw e;
  } finally {
    clearTimeout(timer);
    abort.abort(); // 중간에 그만둔 내려받기를 끊는다 (다 받았으면 아무 일도 없다)
  }
}

module.exports = { readClipboardImage, fetchImage };
