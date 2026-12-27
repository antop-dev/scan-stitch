/*
 * 앱 전체 흐름 자동 점검: electron scripts/selftest.js [출력폴더] [이미지...]
 * 숨겨진 창에서 실제 화면(index.html)에 이미지를 올리고 "이미지 합치기"를 실행한 뒤
 * 결과 이미지(result.png)와 화면 스크린샷(screenshot.png)을 저장한다.
 */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const { fetchImage } = require('../reference-image');

const root = path.join(__dirname, '..');
const outDir = process.argv[2] || path.join(os.tmpdir(), 'scan-stitcher-selftest');
const inputs = process.argv.length > 3
  ? process.argv.slice(3)
  : [path.join(root, '1.1.jpg'), path.join(root, '1.2.jpg')];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  let exitCode = 0;
  try {
    fs.mkdirSync(outDir, { recursive: true });
    const win = new BrowserWindow({
      width: 1280,
      height: 860,
      show: false,
      webPreferences: {
        preload: path.join(root, 'preload.js'),
        contextIsolation: true,
        sandbox: true,
        partition: 'selftest', // 메모리에만 저장해 이전 실행의 설정이 남지 않게 한다
        offscreen: true, // 숨긴 창에서도 화면이 계속 갱신되도록
      },
    });
    // 스캐너 없이 스캔 진행률 표시와 완료 토스트를 확인하기 위한 가짜 장치 (첫 입력 이미지를 스캔 결과로 돌려준다)
    ipcMain.handle('list-scanners', () => [{ id: 'twain:selftest', name: 'selftest' }]);
    ipcMain.handle('scan-image', async (event) => {
      await sleep(300);
      for (const p of [10, 55]) event.sender.send('scan-progress', p);
      await sleep(900);
      event.sender.send('scan-progress', 100);
      await sleep(300);
      return new Uint8Array(fs.readFileSync(inputs[0]));
    });
    const errors = [];
    win.webContents.on('console-message', (e, level, message) => {
      if (level >= 2) errors.push(message);
    });
    await win.loadFile(path.join(root, 'renderer', 'index.html'));
    // React 화면이 그려지고 테스트용 진입점(window.scanApp)이 준비될 때까지 대기
    for (let i = 0; ; i++) {
      if (await win.webContents.executeJavaScript('!!(window.scanApp && window.scanApp.getState)')) break;
      if (i > 100) throw new Error('화면이 준비되지 않았습니다.');
      await sleep(100);
    }

    const payload = inputs.map((p) => ({
      name: path.basename(p),
      mime: /\.png$/i.test(p) ? 'image/png' : 'image/jpeg',
      base64: fs.readFileSync(p).toString('base64'),
    }));
    await win.webContents.executeJavaScript(`(async () => {
      const files = ${JSON.stringify(payload)}.map((f) => {
        const bin = atob(f.base64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new File([bytes], f.name, { type: f.mime });
      });
      await window.scanApp.addFiles(files);
    })()`);

    const t0 = Date.now();
    await win.webContents.executeJavaScript('window.scanApp.runStitch(); 0');
    let state;
    for (;;) {
      await sleep(300);
      state = await win.webContents.executeJavaScript('window.scanApp.getState()');
      if (!state.busy) break;
      if (Date.now() - t0 > 300000) throw new Error('시간 초과');
    }
    const doneToast = await win.webContents.executeJavaScript('document.getElementById("toasts").textContent');
    if (state.hasResult && !/합쳤습니다|처리를 완료/.test(doneToast)) throw new Error('합치기 완료 토스트가 없습니다: ' + doneToast);
    console.log('걸린 시간(ms):', Date.now() - t0, JSON.stringify(state));
    const status = await win.webContents.executeJavaScript(
      'document.getElementById("status").textContent + " | " + document.getElementById("result-info").textContent'
    );
    console.log('상태:', status);
    if (!state.hasResult) throw new Error('결과가 만들어지지 않았습니다.');

    const dataUrl = await win.webContents.executeJavaScript('document.getElementById("result-canvas").toDataURL("image/png")');
    fs.writeFileSync(path.join(outDir, 'result.png'), Buffer.from(dataUrl.split(',')[1], 'base64'));
    await sleep(800); // 화면이 최종 상태로 다시 그려질 때까지 대기
    const shot = await win.webContents.capturePage();
    fs.writeFileSync(path.join(outDir, 'screenshot.png'), shot.toPNG());
    // ---- 영역 자르기: 실제 마우스 드래그로 영역을 지정하고 적용/되돌리기 ----
    const ev = (code) => win.webContents.executeJavaScript(code);
    await sleep(300);
    const cropBtn = () => ev('document.getElementById("btn-crop").disabled');
    const beforeSel = await ev('window.scanApp.getState()');
    if (!beforeSel.cropping || beforeSel.crop || !(await cropBtn())) throw new Error('합친 직후 선택 가능 상태여야 하고 CROP 버튼은 비활성이어야 합니다.');
    const box = await ev(`(() => {
      const r = document.getElementById('result-canvas').getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    })()`);
    const before = await ev('window.scanApp.getState()');
    const mouse = (type, fx, fy) => win.webContents.sendInputEvent({
      type, x: Math.round(box.x + box.w * fx), y: Math.round(box.y + box.h * fy),
      button: 'left', clickCount: 1,
    });
    mouse('mouseMove', 0.2, 0.3);
    mouse('mouseDown', 0.2, 0.3);
    for (let i = 1; i <= 10; i++) { mouse('mouseMove', 0.2 + 0.05 * i, 0.3 + 0.04 * i); await sleep(30); }
    mouse('mouseUp', 0.7, 0.7);
    await sleep(300);
    let st = await ev('window.scanApp.getState()');
    console.log('드래그 선택:', JSON.stringify(st.crop), `(원본 ${before.width}x${before.height})`);
    const exp = { x: before.width * 0.2, y: before.height * 0.3, w: before.width * 0.5, h: before.height * 0.4 };
    const near = (a, b) => Math.abs(a - b) <= Math.max(6, before.width * 0.01);
    if (!st.crop || !near(st.crop.x, exp.x) || !near(st.crop.y, exp.y) || !near(st.crop.w, exp.w) || !near(st.crop.h, exp.h)) {
      throw new Error('드래그 선택 영역이 기대와 다릅니다: ' + JSON.stringify(exp));
    }
    // 오른쪽 아래 모서리를 끌어 크기 조절
    const c0 = st.crop;
    const fx = (c0.x + c0.w) / before.width;
    const fy = (c0.y + c0.h) / before.height;
    mouse('mouseMove', fx, fy);
    mouse('mouseDown', fx, fy);
    for (let i = 1; i <= 5; i++) { mouse('mouseMove', fx - 0.04 * i / 5, fy - 0.04 * i / 5); await sleep(30); }
    mouse('mouseUp', fx - 0.04, fy - 0.04);
    await sleep(200);
    st = await ev('window.scanApp.getState()');
    console.log('모서리 조절 후:', JSON.stringify(st.crop));
    if (!(st.crop.w < c0.w && st.crop.h < c0.h && st.crop.x === c0.x && st.crop.y === c0.y)) {
      throw new Error('모서리 크기 조절이 동작하지 않습니다.');
    }
    await sleep(500);
    fs.writeFileSync(path.join(outDir, 'crop-select.png'), (await win.webContents.capturePage()).toPNG());

    if (await cropBtn()) throw new Error('영역을 고른 뒤에는 CROP 버튼이 활성이어야 합니다.');
    const want = st.crop;
    await ev('document.getElementById("btn-crop").click(); 0');
    await sleep(300);
    st = await ev('window.scanApp.getState()');
    console.log('자르기 후:', st.width + 'x' + st.height, JSON.stringify({ cropping: st.cropping, canReset: st.canReset }));
    if (st.width !== want.w || st.height !== want.h || !st.cropping || st.crop || !st.canReset) throw new Error('자르기 결과가 다릅니다.');
    const cropUrl = await ev('document.getElementById("result-canvas").toDataURL("image/png")');
    fs.writeFileSync(path.join(outDir, 'cropped.png'), Buffer.from(cropUrl.split(',')[1], 'base64'));
    const infoText = await ev('document.getElementById("result-info").textContent');
    console.log('정보:', infoText);

    await ev('window.scanApp.resetCrop(); 0');
    await sleep(200);
    st = await ev('window.scanApp.getState()');
    console.log('원래대로:', st.width + 'x' + st.height);
    if (st.width !== before.width || st.height !== before.height || st.canReset) throw new Error('원래대로 되돌리기가 실패했습니다.');

    // ---- 없어져야 할 UI(좌표 입력칸, 크기 조절 카드 등) ----
    const gone = await ev(`['size-bar','size-info','sel-info','crop-x','crop-y','crop-w','crop-h','btn-crop-all','btn-crop-cancel','crop-bar','resize-bar','res-w','btn-res-apply','btn-res-in','btn-res-out']
      .filter((id) => document.getElementById(id))`);
    if (gone.length) throw new Error('없어야 할 요소가 남아 있습니다: ' + gone.join(', '));
    if (await ev('document.querySelectorAll("select").length')) throw new Error('일치도 기준 콤보박스가 남아 있습니다.');
    const half = await ev('document.getElementById("btn-half").textContent.trim() + "|" + document.getElementById("btn-half").disabled');
    if (half !== '50%|false') throw new Error('50% 버튼 상태가 다릅니다: ' + half);

    // ---- 50% 축소 ----
    await ev('document.getElementById("btn-half").click(); 0');
    await sleep(500);
    st = await ev('window.scanApp.getState()');
    const sizeText = await ev('document.getElementById("result-info").textContent');
    const viewText = await ev('document.getElementById("view-info").textContent');
    console.log('50%:', st.width + 'x' + st.height, '|', sizeText, '|', viewText);
    if (st.width !== Math.round(before.width / 2) || st.height !== Math.round(before.height / 2) || !st.canReset) {
      throw new Error('50% 축소가 동작하지 않습니다.');
    }
    if (!sizeText.includes(`${st.width} × ${st.height}`)) throw new Error('상단 정보의 크기가 다릅니다: ' + sizeText);
    if (!/^보기 배율: \d+%$/.test(viewText)) throw new Error('상단 보기 배율 표시가 다릅니다: ' + viewText);
    const labels = await ev(`['btn-deskew','btn-color','btn-zoom','btn-crop','btn-copy'].map((id) => {
      const b = document.getElementById(id);
      return id + ':' + b.textContent.trim().length + ':' + !!b.querySelector('svg') + ':' + !!b.getAttribute('aria-label');
    })`);
    console.log('아이콘 버튼:', labels.join(' '));
    if (labels.some((l) => !/:0:true:true$/.test(l))) throw new Error('아이콘 전용 버튼이 아닙니다: ' + labels.join(' '));
    // 저장은 아이콘과 글자를 함께 보여준다
    const textButtons = await ev(`['btn-save'].map((id) => {
      const b = document.getElementById(id);
      return b.textContent.trim() + ':' + !!b.querySelector('svg') + ':' + b.disabled;
    }).join(' ')`);
    if (textButtons !== '저장:true:false') throw new Error('저장 버튼이 다릅니다: ' + textButtons);
    const firstBtn = await ev('document.getElementById("btn-save").parentElement.querySelector("button").id');
    if (firstBtn !== 'btn-deskew') throw new Error('툴바의 첫 버튼이 수평보정이 아닙니다: ' + firstBtn);
    const doneMsg = await ev('document.getElementById("status").textContent');
    if (doneMsg.includes('합치기를 완료')) throw new Error('합치기 완료 안내가 남아 있습니다.');
    // ---- 하단 상태 표시줄: 화면 맨 아래에 하나만 있고 상태 메시지가 여기에 나온다 ----
    const bar = await ev(`(() => {
      const bars = document.querySelectorAll('footer');
      const s = document.getElementById('status');
      const r = bars[0].getBoundingClientRect();
      return { count: bars.length, inFooter: !!s.closest('footer'), bottom: Math.round(r.bottom), height: window.innerHeight, text: s.textContent };
    })()`);
    console.log('상태 표시줄:', JSON.stringify(bar));
    if (bar.count !== 1 || !bar.inFooter || Math.abs(bar.bottom - bar.height) > 1) throw new Error('하단 상태 표시줄 위치가 다릅니다: ' + JSON.stringify(bar));
    if (!bar.text.includes('로 크기를 바꿨습니다')) throw new Error('상태 메시지가 상태 표시줄에 나오지 않습니다: ' + bar.text);
    if (await ev(`document.querySelectorAll('[role="status"]').length`) !== 1) throw new Error('상태 표시 요소가 하나가 아닙니다.');
    fs.writeFileSync(path.join(outDir, 'resized.png'), (await win.webContents.capturePage()).toPNG());
    await ev('window.scanApp.resetCrop(); 0');
    await sleep(200);
    st = await ev('window.scanApp.getState()');
    if (st.width !== before.width || st.height !== before.height) throw new Error('크기 조절 후 원래대로가 실패했습니다.');

    // ---- 수평보정: 끝까지 실행되고(글자가 없으면 안내만), 원래대로 되돌릴 수 있다 ----
    const toasts = () => ev(`[...document.querySelectorAll('#toasts > *')].map((t) => t.textContent).join(' / ')`);
    const overlay = () => ev(`!!document.getElementById('busy-overlay') + ':' + !!document.querySelector('[inert]')`);
    // 작업 중 반투명 표시가 뜨고, 취소하면 이미지는 그대로 남는다
    await ev('document.getElementById("btn-deskew").click(); 0');
    if ((await overlay()) !== 'true:true') throw new Error('수평보정 중 작업 표시가 없습니다.');
    await ev('document.getElementById("btn-overlay-cancel").click(); 0');
    await sleep(600);
    st = await ev('window.scanApp.getState()');
    if (st.busy || st.canReset || (await overlay()) !== 'false:false') throw new Error('수평보정 취소가 동작하지 않습니다.');
    await ev('document.getElementById("btn-deskew").click(); 0');
    await sleep(150); // 표시가 화면에 그려질 때까지
    fs.writeFileSync(path.join(outDir, 'deskewing.png'), (await win.webContents.capturePage()).toPNG());
    const tDeskew = Date.now();
    do {
      await sleep(200);
      st = await ev('window.scanApp.getState()');
      if (Date.now() - tDeskew > 120000) throw new Error('수평보정 시간 초과');
    } while (st.busy);
    await sleep(300);
    const deskewMsg = await ev('document.getElementById("status").textContent');
    console.log('수평보정:', st.width + 'x' + st.height, '|', deskewMsg);
    if (!/수평을 맞췄습니다|이미 수평|찾지 못해/.test(deskewMsg)) throw new Error('수평보정이 동작하지 않습니다: ' + deskewMsg);
    if ((await overlay()) !== 'false:false') throw new Error('수평보정이 끝났는데 작업 표시가 남아 있습니다.');
    if (!(await toasts()).includes(deskewMsg)) throw new Error('수평보정 토스트가 없습니다: ' + (await toasts()));
    fs.writeFileSync(path.join(outDir, 'deskewed.png'), (await win.webContents.capturePage()).toPNG());
    if (st.canReset) {
      await ev('window.scanApp.resetCrop(); 0');
      await sleep(200);
      st = await ev('window.scanApp.getState()');
      if (st.width !== before.width || st.height !== before.height) throw new Error('수평보정 후 원래대로가 실패했습니다.');
    }

    // ---- 실행 취소(Ctrl+Z) / 다시 실행(Ctrl+Y): 실제 키 입력으로 크기와 픽셀을 확인 ----
    const key = async (keyCode) => {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers: ['control'] });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers: ['control'] });
      await sleep(300);
    };
    const snap = () => ev(`(async () => {
      const c = document.getElementById('result-canvas');
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', d));
      const s = window.scanApp.getState();
      return [c.width + 'x' + c.height, Array.from(hash.slice(0, 6)).join('.'), s.canReset].join(' ');
    })()`);
    const same = async (want, what) => {
      const got = await snap();
      if (got !== want) throw new Error(`${what}: 기대 ${want}, 실제 ${got}`);
    };
    await ev(`window.scanApp.setCrop({ x: 10, y: 20, w: ${Math.floor(before.width / 2)}, h: ${Math.floor(before.height / 2)} }); 0`);
    const s0 = await snap();
    await ev('window.scanApp.applyCrop(); 0');
    await sleep(200);
    const s1 = await snap();
    await ev('document.getElementById("btn-half").focus(); document.getElementById("btn-half").click(); 0');
    await sleep(500);
    const s2 = await snap();
    if (s0 === s1 || s1 === s2) throw new Error('편집이 적용되지 않았습니다.');
    await key('Z'); await same(s1, '실행 취소 1');
    await key('Z'); await same(s0, '실행 취소 2');
    await key('Y'); await same(s1, '다시 실행 1');
    await key('Y'); await same(s2, '다시 실행 2');
    await ev('window.scanApp.resetCrop(); 0');
    await sleep(200);
    await same(s0, '원래대로');
    await key('Z'); await same(s2, '원래대로를 실행 취소');
    await key('Z'); await same(s1, '실행 취소 3');
    await ev('document.getElementById("btn-75").click(); 0');
    await sleep(500);
    const s3 = await snap();
    if ((await ev('window.scanApp.getState()')).canRedo) throw new Error('새로 편집하면 다시 실행 이력이 비워져야 합니다.');
    await key('Y'); await same(s3, '다시 실행할 것이 없음');
    await key('Z'); await same(s1, '실행 취소 4');
    await key('Z'); await same(s0, '실행 취소 5');
    console.log('실행 취소/다시 실행: 통과');

    // ---- 색보정: 창을 열면 미리보기 필터만 걸리고, 적용하면 미리보기와 같은 변환으로 픽셀이 바뀐다 ----
    const filter = () => ev('document.getElementById("result-canvas").style.filter');
    const mean = () => ev(`(() => {
      const c = document.getElementById('result-canvas');
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      const s = [0, 0, 0];
      for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) s[k] += d[i + k];
      return s.map((v) => v / (d.length / 4));
    })()`);
    const m0 = await mean();
    await ev('document.getElementById("btn-color").click(); 0');
    await sleep(500);
    if (!(await filter()).includes('color-preview-filter')) throw new Error('색보정 미리보기가 걸리지 않습니다.');
    const values = () => ev('document.getElementById("color-values").textContent');
    if (!(await ev('document.getElementById("btn-color-apply").disabled')) || (await values()) !== '32→3280→80128→128176→176224→224') {
      throw new Error('처음 곡선은 그대로여야 합니다: ' + (await values()));
    }
    // 파랑 채널의 가운데 점을 실제 마우스로 끌어 올린다
    await ev('document.getElementById("color-channel-b").click(); 0');
    await sleep(100);
    const dot = await ev('(() => { const r = document.getElementById("curve-point-2").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()');
    const dotMouse = (type, dy) => win.webContents.sendInputEvent({ type, x: Math.round(dot.x), y: Math.round(dot.y + dy), button: 'left', clickCount: 1 });
    dotMouse('mouseMove', 0);
    dotMouse('mouseDown', 0);
    for (let i = 1; i <= 5; i++) { dotMouse('mouseMove', -3 * i); await sleep(30); }
    dotMouse('mouseUp', -15);
    await sleep(300);
    const dragged = Number(((await values()).match(/128→(\d+?)176→/) || [])[1]);
    if (!(dragged > 138 && dragged < 160)) throw new Error('곡선의 점을 끌 수 없습니다: ' + (await values()));
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
    await sleep(100); // Tab 이 아래 focus() 보다 늦게 처리되면 다음 점으로 넘어간다
    await ev('document.getElementById("curve-point-2").focus(); 0');
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Up' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Up' });
    await sleep(200);
    if (!(await values()).includes(`128→${dragged + 1}`)) throw new Error('방향키로 곡선을 조절할 수 없습니다: ' + (await values()));
    await same(s0, '색보정 미리보기는 픽셀을 바꾸지 않음');
    const colorPreviewShot = await win.webContents.capturePage();
    fs.writeFileSync(path.join(outDir, 'color-preview.png'), colorPreviewShot.toPNG());
    await ev('document.getElementById("btn-color-cancel").click(); 0');
    await sleep(300);
    if (await filter()) throw new Error('색보정을 취소했는데 미리보기가 남아 있습니다.');
    await same(s0, '색보정 취소');
    await ev('document.getElementById("btn-color").click(); 0');
    await sleep(300);
    await ev('document.getElementById("btn-color-apply").click(); 0');
    await sleep(500);
    const m1 = await mean();
    console.log('색보정 평균 RGB:', m0.map((v) => v.toFixed(1)).join(','), '->', m1.map((v) => v.toFixed(1)).join(','));
    if (m1[0] !== m0[0] || m1[1] !== m0[1] || !(m1[2] > m0[2])) throw new Error('색보정 결과가 다릅니다.');
    if (await filter()) throw new Error('색보정을 적용한 뒤에도 미리보기 필터가 남아 있습니다.');
    const colorAppliedShot = await win.webContents.capturePage();
    fs.writeFileSync(path.join(outDir, 'color-applied.png'), colorAppliedShot.toPNG());
    // 적용한 이미지를 기준 이미지(SELFTEST_REFERENCE 환경 변수의 파일, 없으면 처음 이미지)에 맞춘다
    const refPath = process.env.SELFTEST_REFERENCE || inputs[0];
    ipcMain.handle('open-images', () => [{ name: '기준.png', data: new Uint8Array(fs.readFileSync(refPath)) }]);
    if (process.env.SELFTEST_REFERENCE) await key('Z');
    await ev('document.getElementById("btn-color").click(); 0');
    await sleep(300);
    if (!(await values()).startsWith('32→3280→80')) throw new Error('적용한 뒤 곡선이 초기화되지 않습니다: ' + (await values()));
    await ev('document.getElementById("btn-color-match").click(); 0');
    const note = () => ev('document.getElementById("color-note").textContent');
    for (let i = 0; !/맞췄습니다|비슷해/.test(await note()); i++) {
      if (i > 100) throw new Error('기준 이미지에 맞추지 못했습니다: ' + (await note()));
      await sleep(100);
    }
    // 붙여넣기와 URL 로 넣어도 같은 결과가 나와야 한다 (사용자의 클립보드는 건드리지 않도록 가짜로 바꾼다)
    const fromFile = await values();
    const sameMatch = async (label, name) => {
      for (let i = 0; !(await note()).startsWith(`"${name}"에 맞췄습니다`); i++) {
        if (i > 100) throw new Error(`${label}: 기준 이미지에 맞추지 못했습니다: ` + (await note()));
        await sleep(100);
      }
      if ((await values()) !== fromFile) throw new Error(`${label}: 파일로 맞춘 곡선과 다릅니다: ` + (await values()));
    };
    const noteHas = async (text) => {
      for (let i = 0; !(await note()).includes(text); i++) {
        if (i > 100) throw new Error(`안내 문구가 없습니다(${text}): ` + (await note()));
        await sleep(100);
      }
    };
    let clip = null;
    ipcMain.handle('read-clipboard-image', () => clip);
    await ev('document.getElementById("btn-color-match-paste").click(); 0');
    await noteHas('클립보드에 이미지가 없습니다');
    clip = { name: '클립보드.png', data: new Uint8Array(fs.readFileSync(refPath)) };
    await ev('document.getElementById("btn-color-match-paste").click(); 0');
    await sameMatch('붙여넣기', '클립보드.png');
    await ev(`(() => {
      const bin = atob(${JSON.stringify(fs.readFileSync(refPath).toString('base64'))});
      const dt = new DataTransfer();
      dt.items.add(new File([Uint8Array.from(bin, (c) => c.charCodeAt(0))], 'ctrl-v.png', { type: 'image/png' }));
      document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    })()`);
    await sameMatch('Ctrl+V', 'ctrl-v.png');
    ipcMain.handle('fetch-image', (e, url) => fetchImage(url));
    const server = http.createServer((req, res) => {
      if (req.url === '/ref.png') res.end(fs.readFileSync(refPath));
      else if (req.url === '/page') res.setHeader('content-type', 'text/html').end('<html></html>');
      else res.writeHead(404).end();
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    await ev('document.getElementById("btn-color-match-url").click(); 0');
    await sleep(200);
    const useUrl = async (url) => {
      await ev('document.getElementById("color-match-url").select(); 0');
      await win.webContents.insertText(url);
      await sleep(100);
      await ev('document.getElementById("btn-color-match-url-ok").click(); 0');
    };
    await useUrl('abc');
    await noteHas('올바른 URL이 아닙니다');
    await useUrl('file:///C:/Windows/win.ini');
    await noteHas('http 또는 https');
    await useUrl(base + '/none.png');
    await noteHas('HTTP 404');
    await useUrl(base + '/page');
    await noteHas('웹 페이지 주소');
    await useUrl(base + '/ref.png');
    await sameMatch('URL', 'ref.png');
    server.close();
    console.log('기준 이미지 붙여넣기/URL: 통과');
    await sleep(500);
    console.log('기준 이미지:', await note(), '|', await values());
    const diff = (await note()).match(/차이 ([\d.]+) → ([\d.]+)/);
    if (!diff || !(Number(diff[2]) < Number(diff[1]))) throw new Error('기준 이미지와 가까워지지 않습니다: ' + (await note()));
    fs.writeFileSync(path.join(outDir, 'color-match.png'), (await win.webContents.capturePage()).toPNG());
    await ev('document.getElementById("btn-color-apply").click(); 0');
    await sleep(500);
    fs.writeFileSync(path.join(outDir, 'color-matched.png'), (await win.webContents.capturePage()).toPNG());
    ipcMain.removeHandler('open-images');
    await key('Z');
    if (!process.env.SELFTEST_REFERENCE) await key('Z');
    await same(s0, '색보정 실행 취소');

    // ---- 저장(Ctrl+S): 저장 대화상자만 가짜로 바꿔 실제로 넘어온 파일 내용을 확인 ----
    const savePath = path.join(outDir, 'saved.png');
    let asked = 0;
    let saved = null;
    let suggested = '';
    ipcMain.handle('choose-save-path', async (e, name) => { asked++; suggested = name; await sleep(600); return savePath; });
    ipcMain.handle('write-file', (e, filePath, bytes) => { saved = { filePath, bytes: Buffer.from(bytes) }; return true; });
    await key('S');
    await key('S'); // 대화상자가 떠 있는 동안 또 눌러도 한 번만 저장한다
    for (let i = 0; !saved && i < 100; i++) await sleep(100);
    await sleep(300);
    if (!saved || asked !== 1 || saved.filePath !== savePath) throw new Error(`Ctrl+S 저장이 다릅니다: 요청 ${asked}번, 저장 ${!!saved}`);
    fs.writeFileSync(savePath, saved.bytes);
    const png = saved.bytes;
    if (png.toString('latin1', 1, 4) !== 'PNG' || png.readUInt32BE(16) !== before.width || png.readUInt32BE(20) !== before.height) {
      throw new Error('Ctrl+S 로 저장한 이미지가 결과와 다릅니다.');
    }
    console.log('Ctrl+S 저장: 통과');

    // ---- 토스트: 저장/복사/되돌리기 알림이 뜨고, 잠시 뒤 사라진다 ----
    if (!/저장했습니다/.test(await toasts())) throw new Error('저장 토스트가 없습니다: ' + (await toasts()));
    ipcMain.handle('copy-image', () => true);
    await ev('document.getElementById("btn-copy").click(); 0');
    for (let i = 0; !/클립보드로 복사했습니다/.test(await toasts()); i++) {
      if (i > 50) throw new Error('복사 토스트가 없습니다: ' + (await toasts()));
      await sleep(100);
    }
    await sleep(3800);
    await ev('document.getElementById("btn-half").click(); 0');
    await sleep(300);
    await ev('window.scanApp.setCrop({ x: 0, y: 0, w: 50, h: 50 }); window.scanApp.applyCrop(); 0');
    await sleep(300);
    if (await toasts()) throw new Error('자르기/크기 줄이기는 토스트를 띄우지 않아야 합니다: ' + (await toasts()));
    await ev('window.scanApp.resetCrop(); 0');
    await sleep(300);
    const shown = await toasts();
    if (!/편집하기 전의/.test(shown)) throw new Error('되돌리기 토스트가 없습니다: ' + shown);
    fs.writeFileSync(path.join(outDir, 'toasts.png'), (await win.webContents.capturePage()).toPNG());
    await sleep(4000);
    if (await toasts()) throw new Error('토스트가 사라지지 않습니다: ' + (await toasts()));
    console.log('토스트:', shown);

    // ---- 스캔: 앱 안에 진행률이 나오고, 끝나면 사라지며 토스트가 뜬다 ----
    const itemsBefore = (await ev('window.scanApp.getState()')).items;
    const scanText = () => ev('(document.getElementById("scan-progress-text") || {}).textContent || ""');
    await ev('document.getElementById("btn-scan").click(); 0');
    await sleep(100);
    const scanStart = await scanText();
    await sleep(700);
    const scanMid = await scanText();
    fs.writeFileSync(path.join(outDir, 'scanning.png'), (await win.webContents.capturePage()).toPNG());
    for (let i = 0; (await scanText()) || !(await toasts()).includes('스캔을 완료했습니다'); i++) {
      if (i > 50) throw new Error('스캔이 끝나지 않거나 완료 토스트가 없습니다: ' + (await toasts()));
      await sleep(100);
    }
    if (!scanStart.includes('동작하는 중') || !scanMid.includes('55%')) throw new Error(`스캔 진행률 표시가 다릅니다: "${scanStart}" "${scanMid}"`);
    if ((await ev('window.scanApp.getState()')).items !== itemsBefore + 1) throw new Error('스캔한 이미지가 추가되지 않았습니다.');
    console.log('스캔 진행률: 통과');

    // ---- 열기: 파일 하나를 합치지 않고 바로 편집한다. 취소하거나 읽을 수 없는 파일이면 화면이 그대로다 ----
    let openReply = [];
    let openSingle = null;
    ipcMain.handle('open-images', (e, single) => { openSingle = single; return openReply; });
    const openFile = async (reply) => {
      openReply = reply;
      await ev('document.getElementById("btn-open").click(); 0');
      await sleep(200);
      for (let i = 0; (await ev('window.scanApp.getState()')).busy; i++) {
        if (i > 100) throw new Error('열기 시간 초과');
        await sleep(100);
      }
      await sleep(200);
    };
    const statusText = () => ev('document.getElementById("status").textContent');
    if ((await ev('document.getElementById("btn-settings").previousElementSibling.id')) !== 'btn-open') throw new Error('열기 버튼이 설정 왼쪽에 없습니다.');
    const beforeOpen = await snap();
    await openFile([]);
    await same(beforeOpen, '열기 취소');
    await openFile([{ name: '깨진파일.png', data: new Uint8Array([1, 2, 3]) }]);
    await same(beforeOpen, '읽을 수 없는 파일 열기');
    if (!(await statusText()).includes('열지 못했습니다')) throw new Error('열기 실패 안내가 없습니다: ' + (await statusText()));
    await openFile([{ name: '편집 원본.png', data: new Uint8Array(fs.readFileSync(path.join(outDir, 'cropped.png'))) }]);
    st = await ev('window.scanApp.getState()');
    const openInfo = await ev('document.getElementById("result-info").textContent');
    console.log('열기:', openInfo, '|', await statusText());
    if (openSingle !== true || st.width !== want.w || st.height !== want.h || st.canUndo || st.canReset || !openInfo.includes('불러온') || st.items !== itemsBefore + 1) {
      throw new Error('열기 결과가 다릅니다: ' + JSON.stringify(st));
    }
    fs.writeFileSync(path.join(outDir, 'opened.png'), (await win.webContents.capturePage()).toPNG());
    const o0 = await snap();
    await ev('document.getElementById("btn-half").click(); 0');
    await sleep(400);
    if ((await snap()) === o0) throw new Error('불러온 이미지를 편집할 수 없습니다.');
    await key('Z'); await same(o0, '불러온 이미지 실행 취소');
    saved = null;
    await key('S');
    for (let i = 0; !saved && i < 100; i++) await sleep(100);
    await sleep(300);
    if (!saved || suggested !== '편집 원본_편집.png') throw new Error('불러온 이미지의 저장 이름이 다릅니다: ' + suggested);

    // ---- 설정 창: 체크가 저장되고, 자동 수평보정을 켜면 합친 뒤 이어서 보정한다 ----
    const saved2 = () => ev('localStorage.getItem("scan-stitch.settings")');
    if ((await saved2()) !== '{"scanSound":true,"stitchSound":true,"autoDeskew":false,"removeBg":true}') throw new Error('설정 기본값이 다릅니다: ' + (await saved2()));
    await ev('document.getElementById("btn-settings").click(); 0');
    await sleep(300);
    for (const id of ['set-scan-sound', 'set-stitch-sound', 'set-auto-deskew']) {
      await ev(`document.getElementById("${id}").click(); 0`);
      await sleep(100);
    }
    if ((await saved2()) !== '{"scanSound":false,"stitchSound":false,"autoDeskew":true,"removeBg":true}') throw new Error('설정이 저장되지 않습니다: ' + (await saved2()));
    await sleep(300);
    fs.writeFileSync(path.join(outDir, 'settings.png'), (await win.webContents.capturePage()).toPNG());
    await ev('document.getElementById("btn-settings-close").click(); 0');
    await sleep(300);
    if (await ev('!!document.getElementById("settings-dialog")')) throw new Error('설정 창이 닫히지 않습니다.');
    // 화면에 그려지지 않을 만큼 짧게 끝날 수도 있으므로 작업 표시가 뜬 적이 있는지 관찰한다
    await ev(`window.__overlaySeen = false;
      new MutationObserver(() => { if (document.getElementById('busy-overlay')) window.__overlaySeen = true; })
        .observe(document.body, { childList: true, subtree: true }); 0`);
    const stitchAgain = async () => {
      await ev('window.scanApp.runStitch(); 0');
      const t = Date.now();
      do {
        await sleep(200);
        st = await ev('window.scanApp.getState()');
        if (Date.now() - t > 300000) throw new Error('자동 수평보정 시간 초과');
      } while (st.busy);
      await sleep(300);
    };
    await stitchAgain();
    const autoLog = await statusText();
    if (!st.hasResult || !(await ev('window.__overlaySeen')) || (await overlay()) !== 'false:false') throw new Error('자동 수평보정이 실행되지 않았습니다.');
    if (!/합쳤습니다|처리를 완료/.test(await toasts()) && !/합치지 못했습니다/.test(autoLog)) throw new Error('자동 수평보정 뒤 완료 알림이 없습니다: ' + (await toasts()));
    console.log('설정/자동 수평보정:', autoLog, '|', await toasts());

    // ---- 누런기 알림: 회색이 누렇게 치우친 이미지는 합친 뒤 색보정을 권하고, 적용하면 강조가 사라진다 ----
    const tinted = () => ev('document.getElementById("btn-color").getAttribute("aria-label").includes("누런기가 있는 것")');
    const stitchGray = async (shift) => {
      await ev('document.getElementById("btn-clear").click(); 0');
      await sleep(200);
      await ev(`(async () => {
        const c = document.createElement('canvas');
        c.width = 600; c.height = 400;
        const x = c.getContext('2d');
        for (let i = 0; i < 12; i++) { const v = 40 + i * 13; x.fillStyle = 'rgb(' + [v, v, v + (${shift})] + ')'; x.fillRect(i * 50, 0, 50, 400); }
        const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
        await window.scanApp.addFiles([new File([blob], 'gray.png', { type: 'image/png' })]);
      })()`);
      await stitchAgain();
    };
    await stitchGray(0);
    if ((await tinted()) || /누런기/.test((await toasts()) + (await statusText()))) throw new Error('중립 회색인데 누런기 알림이 떴습니다.');
    await stitchGray(-15);
    if (!(await tinted()) || !/처리를 완료.*누런기/.test(await toasts()) || !/누런기/.test(await statusText())) {
      throw new Error('누런기 알림이 없습니다: ' + (await toasts()) + ' | ' + (await statusText()));
    }
    fs.writeFileSync(path.join(outDir, 'yellow.png'), (await win.webContents.capturePage()).toPNG());
    await ev('document.getElementById("btn-color").click(); 0');
    await sleep(300);
    await ev('document.getElementById("btn-color-yellow").click(); 0');
    await sleep(200);
    await ev('document.getElementById("btn-color-apply").click(); 0');
    await sleep(300);
    if (await tinted()) throw new Error('색보정을 적용했는데 누런기 강조가 남아 있습니다.');
    console.log('누런기 알림: 통과');

    // ---- 흰 여백 옵션과 설정은 앱을 다시 켜도(화면을 다시 불러와도) 유지된다 ----
    const openSettings = async () => {
      await ev('document.getElementById("btn-settings").click(); 0');
      await sleep(300);
    };
    if (await ev('!!document.getElementById("opt-bg")')) throw new Error('왼쪽 패널에 흰 여백 옵션이 남아 있습니다.');
    await openSettings();
    await ev('document.getElementById("set-remove-bg").click(); 0');
    await sleep(200);
    await win.loadFile(path.join(root, 'renderer', 'index.html'));
    for (let i = 0; !(await ev('!!document.getElementById("btn-settings")')); i++) {
      if (i > 100) throw new Error('다시 불러온 화면이 준비되지 않았습니다.');
      await sleep(100);
    }
    await openSettings();
    const bgState = await ev('document.getElementById("set-remove-bg").dataset.state');
    if (bgState !== 'unchecked' || !(await saved2()).includes('"autoDeskew":true,"removeBg":false')) throw new Error('다시 불러온 뒤 설정이 유지되지 않습니다: ' + bgState + ' ' + (await saved2()));
    console.log('설정 유지: 통과');

    console.log('저장 위치:', outDir);
    if (errors.length) console.log('콘솔 오류:', errors);
  } catch (e) {
    console.error('SELFTEST 실패:', e);
    exitCode = 1;
  }
  app.exit(exitCode);
});
