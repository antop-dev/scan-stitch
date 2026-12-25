const test = require('node:test');
const assert = require('node:assert');
const Stitch = require('../src/stitch-core.js');

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** 가우시안 덩어리와 선으로 이루어진 임의의 컬러 이미지 */
function makeScene(w, h, seed) {
  const r = rng(seed);
  const data = new Uint8ClampedArray(w * h * 4);
  const blobs = [];
  for (let i = 0; i < 80; i++) {
    blobs.push({
      x: r() * w, y: r() * h, s: 6 + r() * 40,
      c: [r() * 255 - 127, r() * 255 - 127, r() * 255 - 127],
    });
  }
  // 실제 스캔처럼 잔 디테일(글자, 선 등)도 포함
  const fine = Math.round((w * h) / 400);
  for (let i = 0; i < fine; i++) {
    blobs.push({
      x: r() * w, y: r() * h, s: 1.5 + r() * 2.5,
      c: [r() * 200 - 100, r() * 200 - 100, r() * 200 - 100],
    });
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = [128, 128, 128];
      for (const b of blobs) {
        const d2 = ((x - b.x) ** 2 + (y - b.y) ** 2) / (2 * b.s * b.s);
        if (d2 > 9) continue;
        const k = Math.exp(-d2);
        c[0] += b.c[0] * k; c[1] += b.c[1] * k; c[2] += b.c[2] * k;
      }
      const p = (y * w + x) * 4;
      data[p] = c[0]; data[p + 1] = c[1]; data[p + 2] = c[2]; data[p + 3] = 255;
    }
  }
  return { width: w, height: h, data };
}

function crop(img, x0, y0, w, h, margin) {
  const m = margin || 0;
  const W = w + 2 * m;
  const H = h + 2 * m;
  const data = new Uint8ClampedArray(W * H * 4).fill(255);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = ((y0 + y) * img.width + x0 + x) * 4;
      const d = ((y + m) * W + x + m) * 4;
      data[d] = img.data[s]; data[d + 1] = img.data[s + 1]; data[d + 2] = img.data[s + 2];
    }
  }
  return { width: W, height: H, data };
}

function maxDiff(a, b) {
  assert.strictEqual(a.width, b.width);
  assert.strictEqual(a.height, b.height);
  let sum = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    sum += Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]);
  }
  return sum / (a.width * a.height * 3);
}

test('일치도 기준은 고정값이다(기본값 0.5)', () => {
  assert.strictEqual(Stitch.STRICT_MIN_SCORE, 0.5);
});

test('위아래 두 장을 합친다', () => {
  const scene = makeScene(500, 700, 1);
  const top = crop(scene, 0, 0, 500, 450);
  const bottom = crop(scene, 0, 250, 500, 450);
  const res = Stitch.stitch([top, bottom]);
  assert.strictEqual(res.unmatched.length, 0);
  assert.strictEqual(res.width, 500);
  assert.strictEqual(res.height, 700);
  assert.ok(maxDiff(res, scene) < 1, '평균 오차 < 1');
});

test('순서가 뒤섞인 2x2 조각을 합친다', () => {
  const scene = makeScene(700, 800, 2);
  const tl = crop(scene, 0, 0, 420, 480);
  const tr = crop(scene, 280, 0, 420, 480);
  const bl = crop(scene, 0, 320, 420, 480);
  const br = crop(scene, 280, 320, 420, 480);
  const res = Stitch.stitch([br, tl, bl, tr]);
  assert.strictEqual(res.unmatched.length, 0);
  assert.strictEqual(res.width, 700);
  assert.strictEqual(res.height, 800);
  assert.ok(maxDiff(res, scene) < 1);
});

test('흰 스캐너 여백이 있어도 합쳐진다', () => {
  const scene = makeScene(500, 700, 3);
  const top = crop(scene, 0, 0, 500, 450, 25);
  const bottom = crop(scene, 0, 250, 500, 450, 25);
  const res = Stitch.stitch([top, bottom]);
  assert.strictEqual(res.unmatched.length, 0);
  // 여백을 제외한 장면 영역이 원본과 같아야 한다
  assert.strictEqual(res.width, 550);
  assert.strictEqual(res.height, 750);
  const inner = crop(res, 25, 25, 500, 700);
  assert.ok(maxDiff(inner, scene) < 1.5);
});

test('겹치지 않는 이미지는 unmatched 로 보고한다', () => {
  const a = makeScene(300, 300, 123457);
  const b = makeScene(300, 300, 98765431);
  const c = crop(a, 0, 100, 300, 200);
  const res = Stitch.stitch([a, c, b]);
  assert.deepStrictEqual(res.unmatched, [2], JSON.stringify(res.pairs));
});

test('onLog 로 이미지 정보, 쌍별 결과, 미결합 원인을 기록한다', () => {
  const a = makeScene(300, 300, 123457);
  const b = makeScene(300, 300, 98765431);
  const c = crop(a, 0, 100, 300, 200);
  a.name = 'a.jpg';
  b.name = 'b.jpg';
  c.name = 'c.jpg';
  const logs = [];
  const res = Stitch.stitch([a, c, b], { onLog: (level, text) => logs.push({ level, text }) });
  assert.deepStrictEqual(res.unmatched, [2]);
  const all = logs.map((l) => l.text).join('\n');
  assert.match(all, /\[이미지 #1\] a\.jpg 300×300px/);
  assert.match(all, /\[쌍 #1\(a\.jpg\) ↔ #2\(c\.jpg\)\].*채택/);
  assert.match(all, /\[쌍 #1\(a\.jpg\) ↔ #3\(b\.jpg\)\].*거절/);
  assert.ok(logs.some((l) => l.level === 'error' && /\[미결합\] #3\(b\.jpg\)/.test(l.text)));
  const json = logs.find((l) => l.level === 'data' && l.text.startsWith('PAIRS_JSON '));
  assert.ok(json, '기계가 읽을 수 있는 쌍 목록(JSON)이 있어야 한다');
  assert.strictEqual(JSON.parse(json.text.slice('PAIRS_JSON '.length)).length, 3);
});

/** 이미지를 중심 기준으로 회전(도)·배율 변환한 새 이미지 (쌍선형 보간, 모서리는 가장자리 값) */
function warp(img, deg, scale) {
  const { width: w, height: h } = img;
  const out = new Uint8ClampedArray(w * h * 4);
  const r = (deg * Math.PI) / 180;
  const cos = Math.cos(r) / scale;
  const sin = Math.sin(r) / scale;
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const u = Math.min(w - 1, Math.max(0, cx + cos * dx + sin * dy));
      const v = Math.min(h - 1, Math.max(0, cy - sin * dx + cos * dy));
      const x0 = Math.floor(u), y0 = Math.floor(v);
      const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
      const fx = u - x0, fy = v - y0;
      for (let c = 0; c < 3; c++) {
        const g = (xx, yy) => img.data[(yy * w + xx) * 4 + c];
        out[(y * w + x) * 4 + c] =
          g(x0, y0) * (1 - fx) * (1 - fy) + g(x1, y0) * fx * (1 - fy) + g(x0, y1) * (1 - fx) * fy + g(x1, y1) * fx * fy;
      }
      out[(y * w + x) * 4 + 3] = 255;
    }
  }
  return { width: w, height: h, data: out };
}

function collectLogs(images, options) {
  const logs = [];
  const res = Stitch.stitch(images, Object.assign({ onLog: (level, text) => logs.push(text) }, options));
  return { res, text: logs.join('\n') };
}

test('모든 채택 쌍을 함께 푸는 전역 배치를 기록한다', () => {
  const scene = makeScene(700, 800, 2);
  const tl = crop(scene, 0, 0, 420, 480);
  const tr = crop(scene, 280, 0, 420, 480);
  const bl = crop(scene, 0, 320, 420, 480);
  const br = crop(scene, 280, 320, 420, 480);
  const { res, text } = collectLogs([br, tl, bl, tr]);
  assert.strictEqual(res.unmatched.length, 0);
  assert.match(text, /\[전역 배치\] 채택된 쌍 \d+개를 함께 최소제곱으로 풀어/);
  assert.ok(maxDiff(res, scene) < 1, '평행 이동만 있는 장면은 여전히 원본과 같아야 한다');
});

test('조금 기울고 늘어난 조각도 회전/배율 보정으로 겹침 어긋남이 줄어든다', () => {
  const scene = makeScene(520, 760, 11);
  const top = crop(scene, 0, 0, 520, 470);
  const bottomFlat = crop(scene, 0, 290, 520, 470);
  const bottom = warp(bottomFlat, 0.5, 1.004); // 스캔 때 살짝 기울고 늘어난 조각
  const base = collectLogs([top, bottom], { refine: false });
  const fixed = collectLogs([top, bottom]);
  assert.strictEqual(fixed.res.unmatched.length, 0);
  assert.match(fixed.text, /\[기하 보정\] 채택: 회전\/배율 포함/);
  assert.ok(fixed.res.placements.some((p) => p.m), '어핀 변환이 배치에 포함돼야 한다');
  // 보정 후 겹침 구역에서 두 조각이 이웃 조각과 훨씬 잘 맞는지: 결과를 원본과 비교(서로 다른 크기면 공통 영역만)
  const diffOf = (res) => {
    const w = Math.min(res.width, scene.width);
    const h = Math.min(res.height, scene.height);
    let sum = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const p = (y * res.width + x) * 4;
      const q = (y * scene.width + x) * 4;
      sum += Math.abs(res.data[p] - scene.data[q]) + Math.abs(res.data[p + 1] - scene.data[q + 1]) + Math.abs(res.data[p + 2] - scene.data[q + 2]);
    }
    return sum / (w * h * 3);
  };
  assert.ok(diffOf(fixed.res) < diffOf(base.res), `보정 후 오차(${diffOf(fixed.res).toFixed(2)})가 보정 전(${diffOf(base.res).toFixed(2)})보다 작아야 한다`);
});

test('조각마다 다른 배경 밝기는 이음선에서 튀지 않게 맞춘다', () => {
  const scene = makeScene(500, 700, 21);
  const top = crop(scene, 0, 0, 500, 450);
  const bottom = crop(scene, 0, 250, 500, 450);
  for (let i = 0; i < bottom.data.length; i += 4) { // 아래 조각만 밝게 찍힌 스캔
    for (let c = 0; c < 3; c++) bottom.data[i + c] = Math.min(255, bottom.data[i + c] + 30);
  }
  // 정답 장면과의 평균 차이(밝기 오프셋)를 이음선 위/아래 40줄에서 각각 재서, 그 단차를 비교한다
  const offset = (res, y0, y1) => {
    let s = 0, n = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = 0; x < res.width; x++) { s += res.data[(y * res.width + x) * 4] - scene.data[(y * scene.width + x) * 4]; n++; }
    }
    return s / n;
  };
  const jump = (res) => Math.abs(offset(res, 290, 330) - offset(res, 370, 410));
  const off = Stitch.stitch([top, bottom], { matchBrightness: false, whitenPaper: false });
  const on = Stitch.stitch([top, bottom], { whitenPaper: false });
  assert.strictEqual(on.unmatched.length, 0);
  assert.ok(jump(off) > 20, `보정 전에는 단차가 커야 한다(${jump(off).toFixed(1)})`);
  assert.ok(jump(on) < jump(off) / 2, `밝기 보정 후 단차(${jump(on).toFixed(1)})가 보정 전(${jump(off).toFixed(1)})의 절반 미만이어야 한다`);
});

test('흰색 임계값보다 어두운 스캐너 바닥 여백(크림색)은 다른 조각의 실제 내용이 있으면 쓰지 않는다', () => {
  const scene = makeScene(500, 700, 31);
  const top = crop(scene, 0, 0, 500, 480);
  const bottom = crop(scene, 0, 220, 500, 480);
  // 아래 조각의 왼쪽 60px 는 스캐너 바닥(크림색, 235 미만이라 흰 여백 제거로는 안 지워짐)
  for (let y = 0; y < bottom.height; y++) {
    for (let x = 0; x < 60; x++) {
      const p = (y * bottom.width + x) * 4;
      bottom.data[p] = 212; bottom.data[p + 1] = 205; bottom.data[p + 2] = 150;
    }
  }
  const { res, text } = collectLogs([top, bottom], { whitenPaper: false });
  assert.strictEqual(res.unmatched.length, 0);
  assert.match(text, /스캐너 바닥\/여백으로 보고 합성에서 제외/);
  // 겹침 구간 아래쪽(y 380..440, x 0..50): 아래 조각의 여백이 아니라 위 조각의 실제 내용이어야 한다
  let sum = 0, n = 0;
  for (let y = 380; y < 440; y++) {
    for (let x = 0; x < 50; x++) {
      const p = (y * res.width + x) * 4;
      const q = (y * scene.width + x) * 4;
      sum += Math.abs(res.data[p] - scene.data[q]) + Math.abs(res.data[p + 1] - scene.data[q + 1]) + Math.abs(res.data[p + 2] - scene.data[q + 2]);
      n += 3;
    }
  }
  assert.ok(sum / n < 2.5, `여백 자리의 평균 오차 ${(sum / n).toFixed(1)} 는 2.5 미만이어야 한다`);
});

test('options.minScore 로 일치도 기준을 바꿀 수 있다 (UI 슬라이더가 넘기는 값)', () => {
  const a = makeScene(300, 300, 123457);
  const b = makeScene(300, 300, 98765431);
  const c = crop(a, 0, 100, 300, 200);
  const strict = Stitch.stitch([a, c, b]);
  assert.deepStrictEqual(strict.unmatched, [2], '기본 기준에서는 무관한 이미지가 제외된다');
  const loose = Stitch.stitch([a, c, b], { minScore: -1 });
  assert.deepStrictEqual(loose.unmatched, [], '기준을 아주 낮추면 무관한 이미지도 억지로 붙는다');
  const logs = [];
  Stitch.stitch([a, c], { minScore: 0.9, onLog: (l, t) => logs.push(t) });
  assert.ok(logs.some((t) => /일치도 기준=0\.9,/.test(t)), '로그에 사용한 기준값이 기록된다');
});

test('소수 픽셀 이동 후에도 선명도를 유지한다 (쌍선형보다 Lanczos 가 덜 뭉개짐)', () => {
  const img = makeScene(300, 300, 5);
  const lapVar = (data, w, x0, y0, x1, y1) => {
    const g = (x, y) => (data[(y * w + x) * 4] + data[(y * w + x) * 4 + 1] + data[(y * w + x) * 4 + 2]) / 3;
    let s = 0, s2 = 0, n = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const l = 4 * g(x, y) - g(x - 1, y) - g(x + 1, y) - g(x, y - 1) - g(x, y + 1);
        s += l; s2 += l * l; n++;
      }
    }
    return s2 / n - (s / n) * (s / n);
  };
  const place = [{ index: 0, x: 0, y: 0, m: { a: 1, b: 0, c: 0, d: 1, tx: 0.5, ty: 0.5 } }];
  const base = { whitenPaper: false, matchBrightness: false };
  const lz = Stitch.compose([img], place, base);
  const bl = Stitch.compose([img], place, Object.assign({ resample: 'bilinear' }, base));
  const ref = lapVar(img.data, img.width, 10, 10, 280, 280);
  const lzRet = lapVar(lz.data, lz.width, 10, 10, 280, 280) / ref;
  const blRet = lapVar(bl.data, bl.width, 10, 10, 280, 280) / ref;
  assert.ok(lzRet > 0.8, `Lanczos 선명도 유지율 ${lzRet.toFixed(2)} 는 0.8 보다 커야 한다`);
  assert.ok(lzRet > blRet + 0.1, `Lanczos(${lzRet.toFixed(2)})가 쌍선형(${blRet.toFixed(2)})보다 선명해야 한다`);
  assert.ok(lzRet < 1.3, `Lanczos 결과가 과하게 샤프해지면(링잉) 안 된다: ${lzRet.toFixed(2)}`);
});
