/*
 * 앱 전체 흐름 자동 점검: electron scripts/selftest.js [출력폴더] [이미지...]
 * 숨겨진 창에서 실제 화면(index.html)에 이미지를 올리고 "이미지 합치기"를 실행한 뒤
 * 결과 이미지(result.png)와 화면 스크린샷(screenshot.png)을 저장한다.
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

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
        offscreen: true, // 숨긴 창에서도 화면이 계속 갱신되도록
      },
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
    const gone = await ev(`['opt-score','size-bar','size-info','sel-info','crop-x','crop-y','crop-w','crop-h','btn-crop-all','btn-crop-cancel','crop-bar','resize-bar','res-w','btn-res-apply','btn-res-in','btn-res-out']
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
    const labels = await ev(`['btn-zoom','btn-crop','btn-save'].map((id) => {
      const b = document.getElementById(id);
      return id + ':' + b.textContent.trim().length + ':' + !!b.querySelector('svg') + ':' + !!b.getAttribute('aria-label');
    })`);
    console.log('아이콘 버튼:', labels.join(' '));
    if (labels.some((l) => !/:0:true:true$/.test(l))) throw new Error('아이콘 전용 버튼이 아닙니다: ' + labels.join(' '));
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

    console.log('저장 위치:', outDir);
    if (errors.length) console.log('콘솔 오류:', errors);
  } catch (e) {
    console.error('SELFTEST 실패:', e);
    exitCode = 1;
  }
  app.exit(exitCode);
});
