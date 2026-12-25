/*
 * 글자 기준 수평 보정 (의존성 없는 순수 JS, stitch-core.js 의 유틸만 사용)
 *
 * 브라우저 Worker(importScripts)와 Node(require) 양쪽에서 사용할 수 있다.
 *
 * 알고리즘
 *  1. 이미지를 축소하고, 주변 평균보다 뚜렷하게 어두운(또는 밝은) 픽셀만 남긴다.
 *  2. 이어진 덩어리 중 글자 크기인 것만 고른다(사진, 표/테두리 선, 먼지는 제외).
 *  3. 여러 각도로 기울여 보며 행별 픽셀 수(투영)를 구한다. 글줄과 각도가 맞으면 글줄과 줄 사이의
 *     차이가 가장 뚜렷해진다. 그 각도가 글자의 기울기다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./stitch-core.js'));
  else root.Deskew = factory(root.Stitch);
})(typeof self !== 'undefined' ? self : this, function (Stitch) {
  'use strict';

  const RAD = Math.PI / 180;
  const WORK_DIM = 1600; // 분석 해상도(긴 변 px)
  const MAX_ANGLE = 15; // 찾는 기울기 범위(±도)
  const COARSE_STEP = 0.25;
  const MIN_ANGLE = 0.05; // 이보다 작은 기울기는 이미 수평으로 본다(2000px 폭에서 약 1.7px)
  const CONTRAST = 20; // 주변 평균과 이만큼 차이 나야 글자 후보
  const MIN_GLYPHS = 12; // 글자 덩어리가 이보다 적으면 판단하지 않는다
  const MIN_CONFIDENCE = 2.8; // 가장 뚜렷한 각도의 점수 / 전체 각도 점수의 중앙값 (실측: 글자 4 이상, 글자 없는 사진/잡음 2.3 이하)

  /** 주변 (2r+1) 박스 평균과의 차이가 큰 픽셀을 1로 표시한다. sign: 1=어두운 글자, -1=밝은 글자 */
  function textMask(gray, w, h, r, sign) {
    const s = w + 1;
    const sum = new Float64Array(s * (h + 1));
    for (let y = 0; y < h; y++) {
      let row = 0;
      for (let x = 0; x < w; x++) {
        row += gray[y * w + x];
        sum[(y + 1) * s + x + 1] = sum[y * s + x + 1] + row;
      }
    }
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - r);
      const y1 = Math.min(h, y + r + 1);
      for (let x = 0; x < w; x++) {
        const x0 = Math.max(0, x - r);
        const x1 = Math.min(w, x + r + 1);
        const mean = (sum[y1 * s + x1] - sum[y0 * s + x1] - sum[y1 * s + x0] + sum[y0 * s + x0]) / ((y1 - y0) * (x1 - x0));
        if ((mean - gray[y * w + x]) * sign > CONTRAST) out[y * w + x] = 1;
      }
    }
    return out;
  }

  /** 글자 크기의 덩어리(8방향 연결)에 속한 픽셀 좌표만 모은다. bin 은 덮어쓴다 */
  function glyphPoints(bin, w, h) {
    const maxSize = Math.max(24, Math.round(Math.max(w, h) * 0.05));
    const stack = new Int32Array(w * h);
    const xs = [];
    const ys = [];
    let glyphs = 0;
    for (let start = 0; start < w * h; start++) {
      if (!bin[start]) continue;
      // stack[0..n) 은 이 덩어리의 모든 픽셀이 된다(읽은 위치 i 까지 처리)
      let n = 0;
      stack[n++] = start;
      bin[start] = 0;
      let x0 = w, x1 = 0, y0 = h, y1 = 0;
      for (let i = 0; i < n; i++) {
        const x = stack[i] % w;
        const y = (stack[i] - x) / w;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) {
          for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
            const q = yy * w + xx;
            if (bin[q]) { bin[q] = 0; stack[n++] = q; }
          }
        }
      }
      const bw = x1 - x0 + 1;
      const bh = y1 - y0 + 1;
      if (Math.max(bw, bh) < 4 || n < 6 || bh > maxSize || bw > maxSize * 3 || bw > bh * 12 || bh > bw * 12) continue;
      glyphs++;
      for (let i = 0; i < n; i++) {
        const x = stack[i] % w;
        xs.push(x - w / 2);
        ys.push((stack[i] - x) / w - h / 2);
      }
    }
    return { xs: Float32Array.from(xs), ys: Float32Array.from(ys), glyphs };
  }

  /** deg 만큼 기울어진 글줄이라고 가정했을 때 줄과 줄 사이가 얼마나 뚜렷한지 */
  function profileScore(pts, deg, prof) {
    const cos = Math.cos(deg * RAD);
    const sin = Math.sin(deg * RAD);
    const { xs, ys } = pts;
    const mid = prof.length / 2;
    prof.fill(0);
    for (let i = 0; i < xs.length; i++) {
      // 0도에서만 픽셀 격자와 딱 맞아 점수가 높아지는 치우침을 줄이려고 두 칸에 나눠 담는다
      const r = ys[i] * cos - xs[i] * sin + mid;
      const k = Math.floor(r);
      const f = r - k;
      prof[k] += 1 - f;
      prof[k + 1] += f;
    }
    let s = 0;
    for (let k = 2; k < prof.length; k++) {
      const d = prof[k] - prof[k - 2];
      s += d * d;
    }
    return s;
  }

  function searchAngle(pts, w, h) {
    const prof = new Float64Array(Math.ceil(Math.hypot(w, h)) + 8);
    const score = (a) => profileScore(pts, a, prof);
    const all = [];
    let best = 0;
    let bestScore = -1;
    const n = Math.round(MAX_ANGLE / COARSE_STEP);
    for (let i = -n; i <= n; i++) {
      const v = score(i * COARSE_STEP);
      all.push(v);
      if (v > bestScore) { bestScore = v; best = i * COARSE_STEP; }
    }
    const atLimit = Math.abs(best) >= MAX_ANGLE - 1e-9;
    for (const step of [0.05, 0.01]) {
      const center = best;
      for (let i = -6; i <= 6; i++) {
        const a = center + i * step;
        const v = score(a);
        if (v > bestScore) { bestScore = v; best = a; }
      }
    }
    all.sort((a, b) => a - b);
    const median = all[all.length >> 1];
    return { angle: best, confidence: median > 0 ? bestScore / median : 0, atLimit };
  }

  /**
   * 글줄의 기울기를 구한다.
   * @returns {{angle:number, confidence:number, glyphs:number, found:boolean}} angle: 도, 시계 방향이 양수
   */
  function estimateSkew(img) {
    const scale = Math.min(1, WORK_DIM / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const { gray } = Stitch.grayAndMask(img, w, h);
    const r = Math.max(8, Math.round(Math.max(w, h) / 80));
    let best = { angle: 0, confidence: 0, glyphs: 0, found: false };
    for (const sign of [1, -1]) {
      const pts = glyphPoints(textMask(gray, w, h, r, sign), w, h);
      if (pts.glyphs < MIN_GLYPHS) continue;
      const s = searchAngle(pts, w, h);
      const found = !s.atLimit && s.confidence >= MIN_CONFIDENCE;
      const cur = { angle: s.angle, confidence: s.confidence, glyphs: pts.glyphs, found };
      if (found && !best.found || found === best.found && s.confidence > best.confidence) best = cur;
    }
    return best;
  }

  /** 회전 후 전체가 들어가는 크기 */
  function rotatedSize(w, h, deg) {
    const cos = Math.abs(Math.cos(deg * RAD));
    const sin = Math.abs(Math.sin(deg * RAD));
    return { width: Math.ceil(w * cos + h * sin - 1e-6), height: Math.ceil(w * sin + h * cos - 1e-6) };
  }

  /** 시계 방향으로 deg 도 돌린다. 잘리지 않게 캔버스를 넓히고 빈 곳은 흰색으로 채운다 */
  function rotate(img, deg, onProgress) {
    const { width: w, height: h } = img;
    const { width: W, height: H } = rotatedSize(w, h, deg);
    const cos = Math.cos(deg * RAD);
    const sin = Math.sin(deg * RAD);
    const cx = (w - 1) / 2;
    const cy = (h - 1) / 2;
    const CX = (W - 1) / 2;
    const CY = (H - 1) / 2;
    const data = new Uint8ClampedArray(W * H * 4).fill(255);
    const px = [0, 0, 0];
    for (let Y = 0; Y < H; Y++) {
      const dy = Y - CY;
      let o = Y * W * 4;
      for (let X = 0; X < W; X++, o += 4) {
        const dx = X - CX;
        const u = cos * dx + sin * dy + cx;
        const v = -sin * dx + cos * dy + cy;
        if (u < -0.5 || v < -0.5 || u > w - 0.5 || v > h - 0.5) continue;
        Stitch.sampleLanczos(img, u, v, px);
        data[o] = px[0];
        data[o + 1] = px[1];
        data[o + 2] = px[2];
      }
      if (onProgress && (Y & 127) === 0) onProgress(Y / H);
    }
    return { width: W, height: H, data };
  }

  return { estimateSkew, rotate, rotatedSize, MIN_ANGLE, MAX_ANGLE };
});
