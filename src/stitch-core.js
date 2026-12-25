/*
 * 이미지 자동 합성 코어 (의존성 없는 순수 JS)
 *
 * 브라우저 Worker(importScripts)와 Node/Electron(require) 양쪽에서 사용할 수 있다.
 *
 * 알고리즘
 *  1. 모든 이미지를 작은 크기의 그레이스케일로 줄인다.
 *  2. 이미지 쌍마다 FFT 기반의 정규화 상호상관(NCC)으로 "겹치는 부분"의 위치(평행 이동량)를 찾는다.
 *     (겹치는 영역의 평균/분산은 적분 이미지로 정확하게 계산)
 *  3. 큰 해상도에서 주변 몇 픽셀을 직접 NCC로 탐색해 픽셀 단위로 정밀하게 맞춘다.
 *  4. 일치도가 높은 쌍부터 연결해 최대 신장 트리를 만들고 모든 이미지의 좌표를 계산한다.
 *  5. 스캐너의 흰 여백은 제외하고, 가장자리에서 멀수록 높은 가중치로 부드럽게 블렌딩한다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Stitch = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ------------------------------------------------------------------ FFT */

  const planCache = new Map();

  function getPlan(n) {
    let plan = planCache.get(n);
    if (plan) return plan;
    const bits = Math.round(Math.log2(n));
    const rev = new Uint32Array(n);
    for (let i = 1; i < n; i++) rev[i] = (rev[i >> 1] >> 1) | ((i & 1) << (bits - 1));
    const cos = new Float64Array(n >> 1);
    const sin = new Float64Array(n >> 1);
    for (let k = 0; k < n >> 1; k++) {
      cos[k] = Math.cos((2 * Math.PI * k) / n);
      sin[k] = Math.sin((2 * Math.PI * k) / n);
    }
    plan = { n, rev, cos, sin };
    planCache.set(n, plan);
    return plan;
  }

  function fft1d(re, im, plan, inverse) {
    const { n, rev, cos, sin } = plan;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    const sgn = inverse ? 1 : -1;
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0, t = 0; k < half; k++, t += step) {
          const wr = cos[t];
          const wi = sgn * sin[t];
          const a = start + k;
          const b = a + half;
          const tr = re[b] * wr - im[b] * wi;
          const ti = re[b] * wi + im[b] * wr;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
    if (inverse) {
      for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
    }
  }

  function fft2d(re, im, W, H, inverse) {
    const planW = getPlan(W);
    const planH = getPlan(H);
    for (let y = 0; y < H; y++) {
      fft1d(re.subarray(y * W, (y + 1) * W), im.subarray(y * W, (y + 1) * W), planW, inverse);
    }
    const cr = new Float64Array(H);
    const ci = new Float64Array(H);
    for (let x = 0; x < W; x++) {
      for (let y = 0; y < H; y++) { cr[y] = re[y * W + x]; ci[y] = im[y * W + x]; }
      fft1d(cr, ci, planH, inverse);
      for (let y = 0; y < H; y++) { re[y * W + x] = cr[y]; im[y * W + x] = ci[y]; }
    }
  }

  function nextPow2(v) {
    let p = 1;
    while (p < v) p <<= 1;
    return p;
  }

  /* -------------------------------------------------------- 이미지 유틸 */

  /**
   * RGBA 이미지를 (outW x outH) 그레이스케일(0..255)과 마스크로 면적 평균 축소.
   * valid(스캐너 여백이 아닌 픽셀=1)가 주어지면 무효 픽셀은 평균에서 빼고,
   * 칸의 절반 이상이 유효한 경우에만 마스크를 1로 둔다.
   * (같은 위치에 있는 여백끼리 일치해 보이는 현상을 막기 위해 매칭에서 제외)
   */
  function grayAndMask(img, outW, outH, valid) {
    const { width: w, height: h, data } = img;
    const gray = new Float32Array(outW * outH);
    const mask = new Uint8Array(outW * outH);
    for (let oy = 0; oy < outH; oy++) {
      const y0 = Math.floor((oy * h) / outH);
      const y1 = Math.max(y0 + 1, Math.floor(((oy + 1) * h) / outH));
      for (let ox = 0; ox < outW; ox++) {
        const x0 = Math.floor((ox * w) / outW);
        const x1 = Math.max(x0 + 1, Math.floor(((ox + 1) * w) / outW));
        let sum = 0;
        let cnt = 0;
        for (let y = y0; y < y1; y++) {
          let p = (y * w + x0) * 4;
          let m = y * w + x0;
          for (let x = x0; x < x1; x++, p += 4, m++) {
            if (valid && !valid[m]) continue;
            sum += 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
            cnt++;
          }
        }
        if (cnt > 0) {
          gray[oy * outW + ox] = sum / cnt;
          if (!valid || cnt * 2 >= (y1 - y0) * (x1 - x0)) mask[oy * outW + ox] = 1;
        }
      }
    }
    return { gray, mask };
  }

  /**
   * 고역 통과 필터: 유효 픽셀만으로 계산한 (2r+1)x(2r+1) 박스 평균을 빼서 완만한 밝기 변화는 제거하고
   * 디테일만 남긴다. 매끄러운 영역끼리 우연히 닮아 보이는 가짜 일치를 줄이고 스캔마다
   * 밝기가 조금 다른 경우에도 강하다.
   */
  function highPass(gm, w, h, r) {
    const { gray, mask } = gm;
    const s = w + 1;
    const IG = new Float64Array(s * (h + 1));
    const IM = new Float64Array(s * (h + 1));
    for (let y = 0; y < h; y++) {
      let rg = 0;
      let rm = 0;
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (mask[i]) { rg += gray[i]; rm += 1; }
        IG[(y + 1) * s + x + 1] = IG[y * s + x + 1] + rg;
        IM[(y + 1) * s + x + 1] = IM[y * s + x + 1] + rm;
      }
    }
    const out = new Float32Array(gray.length);
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - r);
      const y1 = Math.min(h, y + r + 1);
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (!mask[i]) continue;
        const x0 = Math.max(0, x - r);
        const x1 = Math.min(w, x + r + 1);
        const cnt = IM[y1 * s + x1] - IM[y0 * s + x1] - IM[y1 * s + x0] + IM[y0 * s + x0];
        const sum = IG[y1 * s + x1] - IG[y0 * s + x1] - IG[y1 * s + x0] + IG[y0 * s + x0];
        out[i] = gray[i] - sum / cnt;
      }
    }
    return { gray: out, mask };
  }

  /**
   * 매칭용 데이터 준비: 유효 픽셀의 평균을 빼고, 무효 픽셀은 0으로 만든다.
   * (FFT 상관에 쓰는 data, data2=제곱, maskF=마스크 포함)
   */
  function prepare(gm, w, h) {
    const { gray, mask } = gm;
    let mean = 0;
    let nValid = 0;
    for (let i = 0; i < gray.length; i++) if (mask[i]) { mean += gray[i]; nValid++; }
    mean = nValid ? mean / nValid : 0;
    const data = new Float32Array(gray.length);
    const data2 = new Float32Array(gray.length);
    const maskF = new Float32Array(gray.length);
    for (let i = 0; i < gray.length; i++) {
      if (!mask[i]) continue;
      const v = gray[i] - mean;
      data[i] = v;
      data2[i] = v * v;
      maskF[i] = 1;
    }
    return { w, h, data, data2, maskF, nValid };
  }

  /* ------------------------------------------------- 두 장 사이의 위치 */

  const MIN_VARIANCE = 1; // 겹치는 영역의 최소 분산(고역 통과 후, 0..255 기준). 거의 단색인 영역은 무시

  /**
   * B의 원점이 A 좌표계의 (sx, sy)에 놓일 때의 NCC가 최대인 위치를 FFT로 탐색한다.
   * A, B 는 prepare() 결과.
   */
  function spectrum(arr, w, h, W, H) {
    const re = new Float64Array(W * H);
    const im = new Float64Array(W * H);
    for (let y = 0; y < h; y++) re.set(arr.subarray(y * w, (y + 1) * w), y * W);
    fft2d(re, im, W, H, false);
    return { re, im };
  }

  /** 상호상관 두 개(F1⋅conj(G1), F2⋅conj(G2))를 한 번의 역변환으로 계산 (두 결과 모두 실수) */
  function correlatePair(F1, G1, F2, G2, W, H) {
    const size = W * H;
    const re = new Float64Array(size);
    const im = new Float64Array(size);
    for (let k = 0; k < size; k++) {
      const p1r = F1.re[k] * G1.re[k] + F1.im[k] * G1.im[k];
      const p1i = F1.im[k] * G1.re[k] - F1.re[k] * G1.im[k];
      const p2r = F2.re[k] * G2.re[k] + F2.im[k] * G2.im[k];
      const p2i = F2.im[k] * G2.re[k] - F2.re[k] * G2.im[k];
      re[k] = p1r - p2i;
      im[k] = p1i + p2r;
    }
    fft2d(re, im, W, H, true);
    return { c1: re, c2: im };
  }

  /** diag(선택): 후보 위치가 탈락한 이유별 개수를 채워 넣는다 */
  function coarseMatch(A, B, diag) {
    if (diag) Object.assign(diag, { overlapOk: 0, lowArea: 0, lowVar: 0, scored: 0 });
    const W = nextPow2(A.w + B.w - 1);
    const H = nextPow2(A.h + B.h - 1);
    const FA = spectrum(A.data, A.w, A.h, W, H);
    const FA2 = spectrum(A.data2, A.w, A.h, W, H);
    const FMA = spectrum(A.maskF, A.w, A.h, W, H);
    const FB = spectrum(B.data, B.w, B.h, W, H);
    const FB2 = spectrum(B.data2, B.w, B.h, W, H);
    const FMB = spectrum(B.maskF, B.w, B.h, W, H);
    // 겹친 유효 픽셀 수 N, 합 SA/SB, 제곱합 SA2/SB2, 교차합 SAB (모두 마스크된 겹침 영역 기준)
    const p1 = correlatePair(FA, FB, FMA, FMB, W, H);
    const p2 = correlatePair(FA, FMB, FMA, FB, W, H);
    const p3 = correlatePair(FA2, FMB, FMA, FB2, W, H);
    const SAB = p1.c1;
    const NN = p1.c2;
    const SAA = p2.c1;
    const SBB = p2.c2;
    const SAA2 = p3.c1;
    const SBB2 = p3.c2;

    const minValid = Math.min(A.nValid, B.nValid);
    if (minValid === 0) return null;
    const minArea = 0.04 * minValid;
    const refArea = 0.3 * minValid;
    const minOW = Math.max(10, Math.round(0.06 * Math.min(A.w, B.w)));
    const minOH = Math.max(10, Math.round(0.06 * Math.min(A.h, B.h)));
    let best = null;

    for (let sy = -(B.h - 1); sy < A.h; sy++) {
      const oy0 = Math.max(0, sy);
      const oy1 = Math.min(A.h, sy + B.h);
      const oh = oy1 - oy0;
      if (oh < minOH) continue;
      const cy = ((sy % H) + H) % H;
      for (let sx = -(B.w - 1); sx < A.w; sx++) {
        const ox0 = Math.max(0, sx);
        const ox1 = Math.min(A.w, sx + B.w);
        const ow = ox1 - ox0;
        if (ow < minOW) continue;
        const cx = ((sx % W) + W) % W;
        const idx = cy * W + cx;
        const n = NN[idx];
        if (diag) diag.overlapOk++;
        if (n < minArea || n < 50) { if (diag) diag.lowArea++; continue; }
        const sA = SAA[idx];
        const sB = SBB[idx];
        const vA = SAA2[idx] - (sA * sA) / n;
        const vB = SBB2[idx] - (sB * sB) / n;
        if (vA < n * MIN_VARIANCE || vB < n * MIN_VARIANCE) { if (diag) diag.lowVar++; continue; }
        if (diag) diag.scored++;
        const ncc = (SAB[idx] - (sA * sB) / n) / Math.sqrt(vA * vB);
        // 겹치는 면적이 작을수록 우연히 높게 나오는 일치일 가능성이 커서 신뢰도를 낮춘다
        const factor = Math.sqrt(Math.min(1, n / refArea));
        const rank = ncc * factor;
        if (!best || rank > best.rank) best = { sx, sy, ncc, rank, factor, area: n };
      }
    }
    return best;
  }

  /** 주어진 이동량에서의 NCC를 직접 계산 (격자 간격 stride 로 표본추출) */
  function directNCC(gA, mA, wA, hA, gB, mB, wB, hB, sx, sy) {
    const ox0 = Math.max(0, sx);
    const ox1 = Math.min(wA, sx + wB);
    const oy0 = Math.max(0, sy);
    const oy1 = Math.min(hA, sy + hB);
    const ow = ox1 - ox0;
    const oh = oy1 - oy0;
    if (ow < 8 || oh < 8) return -2;
    const stride = Math.max(1, Math.floor(Math.sqrt((ow * oh) / 250000)));
    let n = 0, sA = 0, sB = 0, sAA = 0, sBB = 0, sAB = 0;
    for (let y = oy0; y < oy1; y += stride) {
      let ia = y * wA + ox0;
      let ib = (y - sy) * wB + (ox0 - sx);
      for (let x = ox0; x < ox1; x += stride, ia += stride, ib += stride) {
        if (!mA[ia] || !mB[ib]) continue;
        const a = gA[ia];
        const b = gB[ib];
        n++; sA += a; sB += b; sAA += a * a; sBB += b * b; sAB += a * b;
      }
    }
    if (n < 200) return -2;
    const vA = sAA - (sA * sA) / n;
    const vB = sBB - (sB * sB) / n;
    if (vA < n * MIN_VARIANCE || vB < n * MIN_VARIANCE) return -2;
    return (sAB - (sA * sB) / n) / Math.sqrt(vA * vB);
  }

  function refineMatch(gA, mA, wA, hA, gB, mB, wB, hB, sx0, sy0, radius) {
    let best = { sx: sx0, sy: sy0, ncc: -2 };
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const ncc = directNCC(gA, mA, wA, hA, gB, mB, wB, hB, sx0 + dx, sy0 + dy);
        if (ncc > best.ncc) best = { sx: sx0 + dx, sy: sy0 + dy, ncc };
      }
    }
    return best;
  }

  /* ---------------------------------------------------------- 합성 준비 */

  /** 로그용 간단 통계 (일부 픽셀만 표본추출). 모두 백분율/0~255 정수 */
  function imageStats(img, mask) {
    const n = img.width * img.height;
    const step = Math.max(1, Math.floor(n / 200000));
    let cnt = 0, valid = 0, sum = 0, dark = 0;
    for (let i = 0; i < n; i += step) {
      cnt++;
      if (!mask[i]) continue;
      valid++;
      const p = i * 4;
      const g = (img.data[p] + img.data[p + 1] + img.data[p + 2]) / 3;
      sum += g;
      if (g < 128) dark++;
    }
    return {
      valid: Math.round((100 * valid) / cnt),
      mean: valid ? Math.round(sum / valid) : 0,
      dark: Math.round((100 * dark) / cnt),
    };
  }

  /** 가장자리와 연결된 거의 흰색 영역(스캐너 여백)을 무효(0)로, 나머지는 유효(1)로 표시 */
  function validMask(img, removeBackground, threshold) {
    const { width: w, height: h, data } = img;
    const valid = new Uint8Array(w * h).fill(1);
    if (!removeBackground) return valid;
    const isBg = (idx) => {
      const p = idx * 4;
      return data[p] >= threshold && data[p + 1] >= threshold && data[p + 2] >= threshold;
    };
    const stack = new Int32Array(w * h);
    let top = 0;
    const push = (idx) => {
      if (valid[idx] && isBg(idx)) { valid[idx] = 0; stack[top++] = idx; }
    };
    for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
    while (top > 0) {
      const idx = stack[--top];
      const x = idx % w;
      if (x > 0) push(idx - 1);
      if (x < w - 1) push(idx + 1);
      if (idx >= w) push(idx - w);
      if (idx < w * (h - 1)) push(idx + w);
    }
    return valid;
  }

  /**
   * 유효 픽셀에서 무효 영역/이미지 바깥까지의 거리(chamfer)에서 2를 뺀 값(e). 무효 픽셀은 0.
   * e 가 클수록 이미지 안쪽(가장자리에서 먼) 픽셀이다.
   */
  function edgeDistance(valid, w, h) {
    const s = w + 2;
    const d = new Float32Array(s * (h + 2));
    const BIG = 1e9;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) d[(y + 1) * s + x + 1] = valid[y * w + x] ? BIG : 0;
    }
    const D = Math.SQRT2;
    for (let y = 1; y <= h; y++) {
      for (let x = 1; x <= w; x++) {
        const i = y * s + x;
        if (d[i] === 0) continue;
        d[i] = Math.min(d[i], d[i - 1] + 1, d[i - s] + 1, d[i - s - 1] + D, d[i - s + 1] + D);
      }
    }
    for (let y = h; y >= 1; y--) {
      for (let x = w; x >= 1; x--) {
        const i = y * s + x;
        if (d[i] === 0) continue;
        d[i] = Math.min(d[i], d[i + 1] + 1, d[i + s] + 1, d[i + s + 1] + D, d[i + s - 1] + D);
      }
    }
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const v = d[(y + 1) * s + x + 1];
        if (v === 0) continue;
        out[y * w + x] = Math.max(v - 2, 0.25); // 경계의 번진 픽셀은 가중치를 낮춤
      }
    }
    return out;
  }

  /** 배치 정보에서 "이미지 픽셀 좌표 → 전체 좌표" 변환(a,b,c,d,tx,ty)을 얻는다 */
  function transformOf(p) {
    if (p.m) return { a: p.m.a, b: p.m.b, c: p.m.c, d: p.m.d, tx: p.m.tx, ty: p.m.ty };
    return { a: 1, b: 0, c: 0, d: 1, tx: p.x, ty: p.y };
  }

  const BRIGHTNESS_CELL = 8; // 밝기 보정에 쓰는 저주파 격자 한 칸의 크기(px)
  const SEAM_BAND = 20; // 이음선 부근에서만 두 이미지를 섞는 폭(px)
  const GLARE_TAU = 12; // 같은 칸에서 가장 어두운 이미지보다 이만큼 밝으면 기준 가중치가 e^-1 로 줄어듦(밝기 단계)
  const FLAT_STD = 18; // 칸 안의 밝기 표준편차가 이보다 크면 글자/경계가 있는 칸으로 보고 보정 기준에서 제외
  const REJECT_DIFF = 70; // 같은 자리의 다른 이미지와 평균 밝기가 이보다 크게 다른 평평한 칸은 합성에서 제외

  /**
   * 밝기 보정: 겹치는 이미지들의 저주파(8px 칸 평균) 밝기를 서로 맞추는 보정 필드를 만든다.
   *  - 기준 밝기 = 겹친 이미지들의 가중 평균. 가중치는 (가장자리에서 먼 정도) × (가장 어두운 이미지와의 밝기 차에 따른 감쇠).
   *    스캐너 가장자리의 빛 번짐은 검은 배경을 밝게 "더하기만" 하므로, 같은 자리에서 더 어두운 쪽을 더 믿는다.
   *  - 글자/경계가 있는 칸(밝기 편차 큼)은 몇 px 어긋남만으로도 평균이 크게 달라지므로 기준에서 빼고,
   *    그 칸의 보정값은 주변 칸에서 채운다.
   *  - 마지막으로 보정 필드를 살짝 평활화한다. 디테일(글자 등)은 건드리지 않는다.
   */
  function brightnessCorrections(items, W, H, log) {
    const f = BRIGHTNESS_CELL;
    const Wc = Math.ceil(W / f);
    const Hc = Math.ceil(H / f);
    const N = Wc * Hc;
    const need = 0.5 * f * f;
    const cells = items.map((it) => {
      const cnt = new Float32Array(N);
      const sum = new Float32Array(N * 3);
      const esum = new Float32Array(N);
      const lum2 = new Float32Array(N);
      const { a, b, c, d, tx, ty } = it.T;
      const w = it.im.width;
      const h = it.im.height;
      const data = it.im.data;
      const e = it.e;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const ei = e[y * w + x];
          if (ei === 0) continue;
          let I = Math.floor((a * x + b * y + tx) / f);
          let J = Math.floor((c * x + d * y + ty) / f);
          if (I < 0) I = 0; else if (I >= Wc) I = Wc - 1;
          if (J < 0) J = 0; else if (J >= Hc) J = Hc - 1;
          const q = J * Wc + I;
          const p = (y * w + x) * 4;
          cnt[q]++;
          esum[q] += ei;
          sum[q * 3] += data[p];
          sum[q * 3 + 1] += data[p + 1];
          sum[q * 3 + 2] += data[p + 2];
          const l = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
          lum2[q] += l * l;
        }
      }
      return { cnt, sum, esum, lum2 };
    });

    const K = items.length;
    const corr = items.map(() => new Float32Array(N * 3));
    const known = items.map(() => new Uint8Array(N)); // 1: 보정값 확정, 0: 미정(채울 칸)
    const present = items.map((_, k) => {
      const pr = new Uint8Array(N);
      for (let q = 0; q < N; q++) pr[q] = cells[k].cnt[q] >= need ? 1 : 0;
      return pr;
    });
    const lumOf = new Float64Array(K);
    const flat = new Uint8Array(K);
    const live = new Uint8Array(K); // 이 칸에서 이상치로 빠지지 않은 이미지
    const lums = new Float64Array(K);
    const reject = items.map(() => new Uint8Array(N)); // 1: 이 칸은 이 이미지를 쓰지 않음(스캐너 바닥/여백 등)
    const clampv = (v) => Math.max(-150, Math.min(150, v));
    for (let q = 0; q < N; q++) {
      let np = 0;
      for (let k = 0; k < K; k++) if (present[k][q]) np++;
      if (np < 2) { // 한 장뿐인 칸: 보정 없음(확정)
        for (let k = 0; k < K; k++) if (present[k][q]) known[k][q] = 1;
        continue;
      }
      let nl = 0;
      for (let k = 0; k < K; k++) {
        flat[k] = 0;
        live[k] = 0;
        if (!present[k][q]) continue;
        const c = cells[k];
        const n = c.cnt[q];
        const l = (0.299 * c.sum[q * 3] + 0.587 * c.sum[q * 3 + 1] + 0.114 * c.sum[q * 3 + 2]) / n;
        const sd = Math.sqrt(Math.max(0, c.lum2[q] / n - l * l));
        lumOf[k] = l;
        flat[k] = sd <= FLAT_STD ? 1 : 0;
        live[k] = 1;
        lums[nl++] = l;
      }
      // 이상치 판정: 같은 자리의 (평평한) 이미지 중 가장 어두운 것보다 훨씬 밝은 평평한 칸은 패키지가 아니라
      // 스캐너 바닥/덮개(크림색·흰 여백)나 가장자리 빛 번짐일 가능성이 높다 → 이 이미지는 이 칸에서 쓰지 않는다.
      // 여백/번짐은 밝기를 "더하기만" 하므로 어두운 쪽을 기준으로 삼는다. (다수결은 여백이 여러 장일 때 틀린다)
      let refL = Infinity;
      for (let k = 0; k < K; k++) if (live[k] && flat[k] && lumOf[k] < refL) refL = lumOf[k];
      for (let k = 0; k < K; k++) {
        if (!live[k] || !flat[k]) continue;
        if (lumOf[k] - refL > REJECT_DIFF) { reject[k][q] = 1; live[k] = 0; flat[k] = 0; }
      }
      let nLive = 0;
      let lmin = Infinity;
      let nflat = 0;
      for (let k = 0; k < K; k++) {
        if (!live[k]) continue;
        nLive++;
        if (flat[k]) { nflat++; if (lumOf[k] < lmin) lmin = lumOf[k]; }
      }
      if (nLive < 2) { // 남은 이미지가 한 장뿐이면 보정 없음
        for (let k = 0; k < K; k++) if (live[k]) known[k][q] = 1;
        continue;
      }
      if (nflat < 2) continue; // 기준을 정할 수 없는 칸은 나중에 주변에서 채움
      let wsum = 0, l0 = 0, l1 = 0, l2 = 0;
      for (let k = 0; k < K; k++) {
        if (!flat[k]) continue;
        const c = cells[k];
        const n = c.cnt[q];
        const edgeW = Math.min(1, Math.max(0.02, (c.esum[q] / n - 10) / 150));
        const wgt = edgeW * Math.exp(-Math.max(0, lumOf[k] - lmin) / GLARE_TAU);
        wsum += wgt;
        l0 += (wgt * c.sum[q * 3]) / n;
        l1 += (wgt * c.sum[q * 3 + 1]) / n;
        l2 += (wgt * c.sum[q * 3 + 2]) / n;
      }
      if (wsum <= 0) continue;
      l0 /= wsum; l1 /= wsum; l2 /= wsum;
      for (let k = 0; k < K; k++) {
        if (!flat[k]) continue; // 글자/경계 칸: 미정
        const c = cells[k];
        const n = c.cnt[q];
        corr[k][q * 3] = clampv(l0 - c.sum[q * 3] / n);
        corr[k][q * 3 + 1] = clampv(l1 - c.sum[q * 3 + 1] / n);
        corr[k][q * 3 + 2] = clampv(l2 - c.sum[q * 3 + 2] / n);
        known[k][q] = 1;
      }
    }

    // 이상치 칸은 경계 칸(글자/경계가 섞여 이상치 판정을 피한 칸)까지 포함하도록 한 칸씩 넓힌다
    const rejCount = new Array(K).fill(0);
    for (let k = 0; k < K; k++) {
      const src = reject[k];
      const grown = Uint8Array.from(src);
      for (let y = 0; y < Hc; y++) {
        for (let x = 0; x < Wc; x++) {
          if (!src[y * Wc + x]) continue;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              const yy = y + dy, xx = x + dx;
              if (yy >= 0 && yy < Hc && xx >= 0 && xx < Wc) grown[yy * Wc + xx] = 1;
            }
          }
        }
      }
      // 한 장뿐인 칸(대체할 이미지가 없는 곳)은 되살린다
      for (let q = 0; q < N; q++) {
        if (!grown[q]) continue;
        let others = 0;
        for (let j = 0; j < K; j++) if (j !== k && present[j][q] && !reject[j][q]) others++;
        if (others === 0) grown[q] = 0;
      }
      reject[k] = grown;
      for (let q = 0; q < N; q++) if (grown[q]) rejCount[k]++;
    }
    items.forEach((it, k) => {
      if (rejCount[k]) log('warn', `[밝기 보정] ${it.label}: 다른 이미지와 밝기가 크게 다른 평평한 영역 ${rejCount[k]}칸(약 ${Math.round((rejCount[k] * f * f) / 1000)}k px)은 스캐너 바닥/여백으로 보고 합성에서 제외`);
    });

    // 미정 칸은 주변 확정 칸의 평균으로 채우고(확산), 3x3 평활화를 두 번
    const stat = items.map(() => ({ n: 0, s: [0, 0, 0], max: 0 }));
    for (let k = 0; k < K; k++) {
      fillAndSmooth(corr[k], known[k], present[k], Wc, Hc);
      const st = stat[k];
      for (let q = 0; q < N; q++) {
        if (!present[k][q]) continue;
        const a0 = corr[k][q * 3], a1 = corr[k][q * 3 + 1], a2 = corr[k][q * 3 + 2];
        if (a0 === 0 && a1 === 0 && a2 === 0) continue;
        st.n++;
        st.s[0] += a0; st.s[1] += a1; st.s[2] += a2;
        st.max = Math.max(st.max, Math.abs(a0), Math.abs(a1), Math.abs(a2));
      }
    }
    items.forEach((it, k) => {
      const st = stat[k];
      if (!st.n) return;
      const sg = (v) => (v >= 0 ? '+' : '') + (v / st.n).toFixed(1);
      log('info', `[밝기 보정] ${it.label}: ${st.n}칸에서 평균 R${sg(st.s[0])} G${sg(st.s[1])} B${sg(st.s[2])} (최대 ${st.max.toFixed(0)}) 만큼 이웃에 맞춤`);
    });
    return { corr, reject, Wc, Hc, f };
  }

  /** 미정(known=0) 칸을 이웃 확정 칸 평균으로 채우고(최대 12번 확산), 3x3 평균으로 두 번 평활화 */
  function fillAndSmooth(field, known, present, Wc, Hc) {
    const kn = Uint8Array.from(known);
    for (let it = 0; it < 12; it++) {
      let changed = 0;
      const nk = Uint8Array.from(kn);
      for (let y = 0; y < Hc; y++) {
        for (let x = 0; x < Wc; x++) {
          const q = y * Wc + x;
          if (kn[q] || !present[q]) continue;
          let n = 0, s0 = 0, s1 = 0, s2 = 0;
          for (let dy = -1; dy <= 1; dy++) {
            const yy = y + dy;
            if (yy < 0 || yy >= Hc) continue;
            for (let dx = -1; dx <= 1; dx++) {
              const xx = x + dx;
              if (xx < 0 || xx >= Wc || (!dx && !dy)) continue;
              const r = yy * Wc + xx;
              if (!kn[r]) continue;
              n++; s0 += field[r * 3]; s1 += field[r * 3 + 1]; s2 += field[r * 3 + 2];
            }
          }
          if (n) { field[q * 3] = s0 / n; field[q * 3 + 1] = s1 / n; field[q * 3 + 2] = s2 / n; nk[q] = 1; changed++; }
        }
      }
      kn.set(nk);
      if (!changed) break;
    }
    for (let pass = 0; pass < 2; pass++) {
      const src = Float32Array.from(field);
      for (let y = 0; y < Hc; y++) {
        for (let x = 0; x < Wc; x++) {
          const q = y * Wc + x;
          if (!present[q] || !kn[q]) continue;
          let n = 0, s0 = 0, s1 = 0, s2 = 0;
          for (let dy = -1; dy <= 1; dy++) {
            const yy = y + dy;
            if (yy < 0 || yy >= Hc) continue;
            for (let dx = -1; dx <= 1; dx++) {
              const xx = x + dx;
              if (xx < 0 || xx >= Wc) continue;
              const r = yy * Wc + xx;
              if (!present[r] || !kn[r]) continue;
              n++; s0 += src[r * 3]; s1 += src[r * 3 + 1]; s2 += src[r * 3 + 2];
            }
          }
          if (n) { field[q * 3] = s0 / n; field[q * 3 + 1] = s1 / n; field[q * 3 + 2] = s2 / n; }
        }
      }
    }
  }

  /**
   * 합성.
   *  - 이음선: 각 위치에서 가장자리에서 가장 먼(=가장 안쪽) 이미지 한 장을 쓰고, 이음선 부근(SEAM_BAND px)에서만 이웃을 섞는다.
   *    (평균 내는 방식은 몇 px 어긋나면 글자가 이중으로 보임)
   *  - 밝기 보정: 저주파 보정 필드를 더해 조각마다 다른 배경 밝기를 이음선에서 튀지 않게 맞춘다.
   *  - 각 이미지는 어핀 변환(placement.m)이 있으면 그에 따라 배치한다(없으면 x,y 평행 이동).
   */
  function compose(images, placements, options) {
    const opts = options || {};
    const onProgress = opts.onProgress || function () {};
    const log = opts.onLog || function () {};
    const items = placements.map((p, k) => {
      const im = images[p.index];
      onProgress(0.85 + 0.03 * (k / placements.length), '합성 준비 중…');
      const valid = opts.masks ? opts.masks[p.index] : validMask(im, opts.removeBackground !== false, opts.bgThreshold || 235);
      return {
        im,
        T: transformOf(p),
        e: edgeDistance(valid, im.width, im.height),
        label: `#${p.index + 1}${im.name ? '(' + im.name + ')' : ''}`,
      };
    });

    // 전체 크기: 각 이미지 네 모서리(픽셀 중심)를 변환해서 구한다
    let minXc = Infinity, minYc = Infinity, maxXc = -Infinity, maxYc = -Infinity;
    for (const it of items) {
      const { a, b, c, d, tx, ty } = it.T;
      const w1 = it.im.width - 1;
      const h1 = it.im.height - 1;
      for (const [x, y] of [[0, 0], [w1, 0], [0, h1], [w1, h1]]) {
        const X = a * x + b * y + tx;
        const Y = c * x + d * y + ty;
        minXc = Math.min(minXc, X); maxXc = Math.max(maxXc, X);
        minYc = Math.min(minYc, Y); maxYc = Math.max(maxYc, Y);
      }
    }
    const minX = Math.floor(minXc + 1e-6);
    const minY = Math.floor(minYc + 1e-6);
    const W = Math.ceil(maxXc - 1e-6) - minX + 1;
    const H = Math.ceil(maxYc - 1e-6) - minY + 1;
    for (const it of items) {
      const T = it.T;
      T.tx -= minX;
      T.ty -= minY;
      const det = T.a * T.d - T.b * T.c;
      it.ia = T.d / det; it.ib = -T.b / det; it.ic = -T.c / det; it.id = T.a / det;
      it.isInt = T.a === 1 && T.b === 0 && T.c === 0 && T.d === 1 && Number.isInteger(T.tx) && Number.isInteger(T.ty);
      const w1 = it.im.width - 1;
      const h1 = it.im.height - 1;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [x, y] of [[0, 0], [w1, 0], [0, h1], [w1, h1]]) {
        const X = T.a * x + T.b * y + T.tx;
        const Y = T.c * x + T.d * y + T.ty;
        x0 = Math.min(x0, X); x1 = Math.max(x1, X);
        y0 = Math.min(y0, Y); y1 = Math.max(y1, Y);
      }
      it.bx0 = Math.max(0, Math.floor(x0)); it.bx1 = Math.min(W - 1, Math.ceil(x1));
      it.by0 = Math.max(0, Math.floor(y0)); it.by1 = Math.min(H - 1, Math.ceil(y1));
    }

    const useBright = opts.matchBrightness !== false && items.length > 1;
    const bc = useBright ? brightnessCorrections(items, W, H, log) : null;
    const seamBand = opts.seamBand !== undefined ? opts.seamBand : SEAM_BAND;
    // 회전/소수 픽셀 이동이 있는 조각을 다시 표본화할 때의 보간: 기본 Lanczos-3(선명도 유지), 'bilinear' 는 비교/시험용
    const lanczos = opts.resample !== 'bilinear';
    log('info', `[합성 방식] 이음선 부근 ${seamBand}px 만 섞고 나머지는 가장 안쪽 이미지 1장을 사용, 밝기 보정=${useBright}`);

    const out = new Uint8ClampedArray(W * H * 4);
    const emax = new Float32Array(W);
    const eRows = items.map(() => new Float32Array(W));
    const px = [0, 0, 0];
    const cr = [0, 0, 0];

    for (let Y = 0; Y < H; Y++) {
      emax.fill(0);
      for (let k = 0; k < items.length; k++) {
        const it = items[k];
        if (Y < it.by0 || Y > it.by1) continue;
        const er = eRows[k];
        const { tx, ty } = it.T;
        const w = it.im.width;
        const h = it.im.height;
        const e = it.e;
        const rej = bc ? bc.reject[k] : null;
        const rowBase = bc ? ((Y / bc.f) | 0) * bc.Wc : 0;
        for (let X = it.bx0; X <= it.bx1; X++) {
          let v = 0;
          if (it.isInt) {
            const u = X - tx;
            const vv = Y - ty;
            if (u >= 0 && u < w && vv >= 0 && vv < h) v = e[vv * w + u];
          } else {
            const u = Math.round(it.ia * (X - tx) + it.ib * (Y - ty));
            const vv = Math.round(it.ic * (X - tx) + it.id * (Y - ty));
            if (u >= 0 && u < w && vv >= 0 && vv < h) v = e[vv * w + u];
          }
          if (v > 0 && rej && rej[rowBase + ((X / bc.f) | 0)]) v = 0; // 스캐너 바닥/여백으로 판정된 칸은 쓰지 않음
          er[X] = v;
          if (v > emax[X]) emax[X] = v;
        }
      }

      let o = Y * W * 4;
      for (let X = 0; X < W; X++, o += 4) {
        const m = emax[X];
        out[o + 3] = 255;
        if (m <= 0) { out[o] = out[o + 1] = out[o + 2] = 255; continue; }
        let r = 0, g = 0, b = 0, wsum = 0;
        for (let k = 0; k < items.length; k++) {
          const it = items[k];
          if (Y < it.by0 || Y > it.by1 || X < it.bx0 || X > it.bx1) continue;
          const e = eRows[k][X];
          if (e <= 0) continue;
          let wgt = 1;
          if (e < m) {
            wgt = seamBand > 0 ? 1 - (m - e) / seamBand : 0;
            if (wgt <= 0) continue;
          }
          const im = it.im;
          const T = it.T;
          if (it.isInt) {
            const p = ((Y - T.ty) * im.width + (X - T.tx)) * 4;
            px[0] = im.data[p]; px[1] = im.data[p + 1]; px[2] = im.data[p + 2];
          } else {
            const u = it.ia * (X - T.tx) + it.ib * (Y - T.ty);
            const v = it.ic * (X - T.tx) + it.id * (Y - T.ty);
            if (lanczos) sampleLanczos(im, u, v, px);
            else sampleBilinear(im, u, v, px);
          }
          if (bc) {
            correctionAt(bc, k, X, Y, cr);
            px[0] += cr[0]; px[1] += cr[1]; px[2] += cr[2];
          }
          r += wgt * px[0]; g += wgt * px[1]; b += wgt * px[2];
          wsum += wgt;
        }
        out[o] = r / wsum;
        out[o + 1] = g / wsum;
        out[o + 2] = b / wsum;
      }
      if ((Y & 63) === 0) onProgress(0.88 + 0.12 * (Y / H), '이미지를 합성하는 중…');
    }
    if (opts.whitenPaper !== false) whitenPaper(out, W, H, opts.onLog);
    return { width: W, height: H, data: out };
  }

  /* Lanczos-3 커널 표(단위 길이당 LZ_N 칸) */
  const LZ_N = 256;
  const LZ_TABLE = (() => {
    const t = new Float32Array(3 * LZ_N + 2);
    for (let i = 0; i < t.length; i++) {
      const x = i / LZ_N;
      if (x === 0) t[i] = 1;
      else if (x >= 3) t[i] = 0;
      else {
        const a = Math.PI * x;
        t[i] = (3 * Math.sin(a) * Math.sin(a / 3)) / (a * a);
      }
    }
    return t;
  })();
  const lzx = new Float64Array(6);
  const lzy = new Float64Array(6);
  const lzix = new Int32Array(6);
  const lziy = new Int32Array(6);

  /**
   * (u, v) 위치(이미지 픽셀 좌표, 소수 가능)의 색을 Lanczos-3(6x6 탭)으로 읽는다. 범위 밖은 가장자리 값.
   * 쌍선형 보간은 소수 픽셀 이동(특히 0.5px)에서 디테일이 크게 뭉개지지만 Lanczos 는 선명도를 대부분 유지한다.
   */
  function sampleLanczos(im, u, v, out) {
    const w = im.width;
    const h = im.height;
    if (u < 0) u = 0; else if (u > w - 1) u = w - 1;
    if (v < 0) v = 0; else if (v > h - 1) v = h - 1;
    const x0 = Math.floor(u);
    const y0 = Math.floor(v);
    const fx = u - x0;
    const fy = v - y0;
    let sx = 0, sy = 0;
    for (let k = 0; k < 6; k++) {
      const tx = fx - (k - 2);
      const ty = fy - (k - 2);
      const wx = LZ_TABLE[Math.round((tx < 0 ? -tx : tx) * LZ_N)];
      const wy = LZ_TABLE[Math.round((ty < 0 ? -ty : ty) * LZ_N)];
      lzx[k] = wx; lzy[k] = wy; sx += wx; sy += wy;
      let ix = x0 + k - 2;
      let iy = y0 + k - 2;
      lzix[k] = ix < 0 ? 0 : ix > w - 1 ? w - 1 : ix;
      lziy[k] = iy < 0 ? 0 : iy > h - 1 ? h - 1 : iy;
    }
    const d = im.data;
    let r = 0, g = 0, b = 0;
    for (let j = 0; j < 6; j++) {
      const row = lziy[j] * w;
      const wyj = lzy[j];
      let rr = 0, gg = 0, bb = 0;
      for (let i = 0; i < 6; i++) {
        const p = (row + lzix[i]) * 4;
        const wxi = lzx[i];
        rr += d[p] * wxi; gg += d[p + 1] * wxi; bb += d[p + 2] * wxi;
      }
      r += rr * wyj; g += gg * wyj; b += bb * wyj;
    }
    const norm = 1 / (sx * sy);
    out[0] = r * norm; out[1] = g * norm; out[2] = b * norm;
  }

  /** (u, v) 위치(이미지 픽셀 좌표, 소수 가능)의 색을 쌍선형 보간으로 읽는다. 범위 밖은 가장자리 값 */
  function sampleBilinear(im, u, v, out) {
    const w = im.width;
    const h = im.height;
    if (u < 0) u = 0; else if (u > w - 1) u = w - 1;
    if (v < 0) v = 0; else if (v > h - 1) v = h - 1;
    const x0 = Math.floor(u);
    const y0 = Math.floor(v);
    const x1 = x0 + 1 < w ? x0 + 1 : x0;
    const y1 = y0 + 1 < h ? y0 + 1 : y0;
    const fx = u - x0;
    const fy = v - y0;
    const d = im.data;
    const p00 = (y0 * w + x0) * 4;
    const p10 = (y0 * w + x1) * 4;
    const p01 = (y1 * w + x0) * 4;
    const p11 = (y1 * w + x1) * 4;
    const w00 = (1 - fx) * (1 - fy);
    const w10 = fx * (1 - fy);
    const w01 = (1 - fx) * fy;
    const w11 = fx * fy;
    out[0] = d[p00] * w00 + d[p10] * w10 + d[p01] * w01 + d[p11] * w11;
    out[1] = d[p00 + 1] * w00 + d[p10 + 1] * w10 + d[p01 + 1] * w01 + d[p11 + 1] * w11;
    out[2] = d[p00 + 2] * w00 + d[p10 + 2] * w10 + d[p01 + 2] * w01 + d[p11 + 2] * w11;
  }

  /** 이미지 k 의 밝기 보정 필드를 (X, Y) 에서 쌍선형 보간해 out[0..2] 에 쓴다 */
  function correctionAt(bc, k, X, Y, out) {
    const { corr, Wc, Hc, f } = bc;
    let fx = (X - (f - 1) / 2) / f;
    let fy = (Y - (f - 1) / 2) / f;
    if (fx < 0) fx = 0; else if (fx > Wc - 1) fx = Wc - 1;
    if (fy < 0) fy = 0; else if (fy > Hc - 1) fy = Hc - 1;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const x1 = x0 + 1 < Wc ? x0 + 1 : x0;
    const y1 = y0 + 1 < Hc ? y0 + 1 : y0;
    const tx = fx - x0;
    const ty = fy - y0;
    const c = corr[k];
    const q00 = (y0 * Wc + x0) * 3;
    const q10 = (y0 * Wc + x1) * 3;
    const q01 = (y1 * Wc + x0) * 3;
    const q11 = (y1 * Wc + x1) * 3;
    const w00 = (1 - tx) * (1 - ty);
    const w10 = tx * (1 - ty);
    const w01 = (1 - tx) * ty;
    const w11 = tx * ty;
    out[0] = c[q00] * w00 + c[q10] * w10 + c[q01] * w01 + c[q11] * w11;
    out[1] = c[q00 + 1] * w00 + c[q10 + 1] * w10 + c[q01 + 1] * w01 + c[q11 + 1] * w11;
    out[2] = c[q00 + 2] * w00 + c[q10 + 2] * w10 + c[q01 + 2] * w01 + c[q11 + 2] * w11;
  }

  /**
   * 용지의 흰색(스캔마다 233~240 정도의 회색빛)을 순백(255)으로 맞춘다.
   * 가장 흔한 밝은 값(용지 색)을 찾아 그 값이 255 가 되도록 밝은 쪽 채널만 늘려서,
   * 조각마다 흰색 밝기가 달라 생기는 얼룩/이음매를 없앤다. 어두운 색은 거의 그대로 둔다.
   */
  function whitenPaper(out, W, H, log) {
    log = log || function () {};
    const hist = new Float64Array(256);
    const n = W * H;
    for (let i = 0; i < n; i++) {
      const p = i * 4;
      hist[Math.min(out[p], out[p + 1], out[p + 2])]++;
    }
    let peak = -1;
    let best = 0;
    for (let v = 200; v <= 250; v++) {
      const s = hist[v - 1] + hist[v] + hist[v + 1];
      if (s > best) { best = s; peak = v; }
    }
    if (peak < 0 || best < n * 0.02) { // 뚜렷한 흰 용지 영역이 없으면 건드리지 않는다
      log('info', '[흰색 보정] 뚜렷한 흰 용지 영역이 없어 건너뜀');
      return;
    }
    const LO = 150;
    const white = peak - 4;
    log('info', `[흰색 보정] 용지 흰색 값 ${peak} → 기준 ${white} 이상을 255 로 보정`);
    const gain = (255 - LO) / (white - LO);
    const lut = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v++) lut[v] = v <= LO ? v : LO + (v - LO) * gain;
    for (let i = 0; i < n; i++) {
      const p = i * 4;
      out[p] = lut[out[p]];
      out[p + 1] = lut[out[p + 1]];
      out[p + 2] = lut[out[p + 2]];
    }
  }

  /* ------------------------------------------- 전역 배치 / 기하 보정 */

  /** 작은 밀집 선형계 A x = b 를 부분 피벗 가우스 소거로 푼다 (A, b 는 덮어씀) */
  function solveDense(A, b, n) {
    for (let c = 0; c < n; c++) {
      let piv = c;
      let best = Math.abs(A[c * n + c]);
      for (let r = c + 1; r < n; r++) {
        const v = Math.abs(A[r * n + c]);
        if (v > best) { best = v; piv = r; }
      }
      if (best < 1e-12) continue;
      if (piv !== c) {
        for (let k = 0; k < n; k++) { const t = A[c * n + k]; A[c * n + k] = A[piv * n + k]; A[piv * n + k] = t; }
        const t = b[c]; b[c] = b[piv]; b[piv] = t;
      }
      for (let r = c + 1; r < n; r++) {
        const f = A[r * n + c] / A[c * n + c];
        if (f === 0) continue;
        for (let k = c; k < n; k++) A[r * n + k] -= f * A[c * n + k];
        b[r] -= f * b[c];
      }
    }
    const x = new Float64Array(n);
    for (let r = n - 1; r >= 0; r--) {
      let s = b[r];
      for (let k = r + 1; k < n; k++) s -= A[r * n + k] * x[k];
      const d = A[r * n + r];
      x[r] = Math.abs(d) < 1e-12 ? 0 : s / d;
    }
    return x;
  }

  /**
   * 전역 평행 이동 배치: 채택된 모든 쌍(i→j 이동량)을 한꺼번에 가중 최소제곱으로 풀어 각 이미지의 위치를 정한다.
   * 최대 신장 트리는 쌍 하나만 쓰기 때문에 측정 오차가 경로를 따라 쌓이고 순환 쌍의 불일치가 무시되는데,
   * 이렇게 풀면 모든 쌍의 오차가 골고루 나뉜다. 어긋난 쌍은 반복 재가중(IRLS)으로 영향을 줄인다.
   * @returns Map(이미지 index → {x, y}) (소수)
   */
  function solveTranslations(group, edges, init, log, label) {
    const m = group.length;
    const idx = new Map(group.map((g, k) => [g, k]));
    const pos = group.map((g) => ({ x: init.get(g).x, y: init.get(g).y }));
    const anchor = 0;
    const wts = edges.map((e) => e.score * e.score);
    const resid = (e) => {
      const pi = pos[idx.get(e.i)];
      const pj = pos[idx.get(e.j)];
      return Math.hypot(pj.x - pi.x - e.sx, pj.y - pi.y - e.sy);
    };
    const stats = () => {
      let mx = 0, s2 = 0;
      for (const e of edges) { const r = resid(e); mx = Math.max(mx, r); s2 += r * r; }
      return { max: mx, rms: Math.sqrt(s2 / Math.max(1, edges.length)) };
    };
    const before = stats();
    for (let iter = 0; iter < 6; iter++) {
      const A = new Float64Array(m * m);
      const bx = new Float64Array(m);
      const by = new Float64Array(m);
      edges.forEach((e, t) => {
        const r = resid(e);
        const w = wts[t] / (1 + (r / 2) * (r / 2));
        const i = idx.get(e.i);
        const j = idx.get(e.j);
        A[i * m + i] += w; A[j * m + j] += w; A[i * m + j] -= w; A[j * m + i] -= w;
        bx[j] += w * e.sx; bx[i] -= w * e.sx;
        by[j] += w * e.sy; by[i] -= w * e.sy;
      });
      const BIG = 1e6;
      const ax = init.get(group[anchor]);
      A[anchor * m + anchor] += BIG;
      bx[anchor] += BIG * ax.x;
      by[anchor] += BIG * ax.y;
      const A2 = Float64Array.from(A);
      const xs = solveDense(A, bx, m);
      const ys = solveDense(A2, by, m);
      for (let k = 0; k < m; k++) { pos[k].x = xs[k]; pos[k].y = ys[k]; }
    }
    const after = stats();
    log('info', `[전역 배치] 채택된 쌍 ${edges.length}개를 함께 최소제곱으로 풀어 위치 결정: 쌍 잔차 최대 ${before.max.toFixed(1)}→${after.max.toFixed(1)}px, 제곱평균 ${before.rms.toFixed(2)}→${after.rms.toFixed(2)}px (신장 트리만 쓸 때 → 전체 사용)`);
    for (const e of edges) {
      const r = resid(e);
      if (r > 1.5) log('detail', `    쌍 ${label(e.i)} ↔ ${label(e.j)} 잔차 ${r.toFixed(1)}px (측정 ${e.sx},${e.sy}) — 영향이 줄어들도록 가중치 낮춤`);
    }
    return new Map(group.map((g, k) => [g, pos[k]]));
  }

  const REF_PATCH = 64; // 패치 한 변(축소 해상도 px)
  const REF_SEARCH = 5; // 탐색 반경(축소 해상도 px)
  const REF_MAX_PATCH = 48; // 쌍당 최대 패치 수
  const REF_MIN_NCC = 0.6;

  function refToGlobal(st, x, y) {
    const dx = x - st.cx;
    const dy = y - st.cy;
    return { x: st.px + st.a * dx + st.b * dy, y: st.py + st.c * dx + st.d * dy };
  }

  function refToLocal(st, X, Y) {
    const det = st.a * st.d - st.b * st.c;
    const dx = X - st.px;
    const dy = Y - st.py;
    return { x: st.cx + (st.d * dx - st.b * dy) / det, y: st.cy + (-st.c * dx + st.a * dy) / det };
  }

  function refBBox(st) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of [[0, 0], [st.fw - 1, 0], [0, st.fh - 1], [st.fw - 1, st.fh - 1]]) {
      const g = refToGlobal(st, x, y);
      x0 = Math.min(x0, g.x); x1 = Math.max(x1, g.x);
      y0 = Math.min(y0, g.y); y1 = Math.max(y1, g.y);
    }
    return { x0, y0, x1, y1 };
  }

  /** 두 이미지의 한 지점(전체 좌표 gx, gy 부근)을 작은 패치 NCC 로 맞춰 본다. 실패하면 null */
  function matchPatch(si, sj, sti, stj, gx, gy) {
    const P = REF_PATCH;
    const R = REF_SEARCH;
    const half = P >> 1;
    const pi = refToLocal(sti, gx, gy);
    const pj = refToLocal(stj, gx, gy);
    const tix = Math.round((pi.x + 0.5) * si.rx - 0.5) - half;
    const tiy = Math.round((pi.y + 0.5) * si.ry - 0.5) - half;
    const tjx = Math.round((pj.x + 0.5) * sj.rx - 0.5) - half;
    const tjy = Math.round((pj.y + 0.5) * sj.ry - 0.5) - half;
    if (tix < 0 || tiy < 0 || tix + P > si.w || tiy + P > si.h) return null;
    if (tjx - R < 0 || tjy - R < 0 || tjx + P + R > sj.w || tjy + P + R > sj.h) return null;

    const gi = si.g, mi = si.m, gj = sj.g, mj = sj.m;
    // 템플릿(이미지 i) 통계: 유효 비율과 분산
    let n0 = 0, s0 = 0, ss0 = 0, tot = 0;
    for (let y = 0; y < P; y += 2) {
      for (let x = 0; x < P; x += 2) {
        tot++;
        const q = (tiy + y) * si.w + tix + x;
        if (!mi[q]) continue;
        const v = gi[q];
        n0++; s0 += v; ss0 += v * v;
      }
    }
    if (n0 < 0.8 * tot) return null;
    if (ss0 / n0 - (s0 / n0) * (s0 / n0) < 4) return null; // 무늬 없는 평평한 영역

    const side = 2 * R + 1;
    const ncc = new Float32Array(side * side).fill(-2);
    let best = -2, bx = 0, by = 0;
    for (let dy = -R; dy <= R; dy++) {
      for (let dx = -R; dx <= R; dx++) {
        let n = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
        for (let y = 0; y < P; y += 2) {
          const qi = (tiy + y) * si.w + tix;
          const qj = (tjy + dy + y) * sj.w + tjx + dx;
          for (let x = 0; x < P; x += 2) {
            if (!mi[qi + x] || !mj[qj + x]) continue;
            const a = gi[qi + x];
            const b = gj[qj + x];
            n++; sa += a; sb += b; saa += a * a; sbb += b * b; sab += a * b;
          }
        }
        if (n < 0.7 * tot) continue;
        const va = saa - (sa * sa) / n;
        const vb = sbb - (sb * sb) / n;
        if (va < n * 4 || vb < n * 4) continue;
        const v = (sab - (sa * sb) / n) / Math.sqrt(va * vb);
        ncc[(dy + R) * side + dx + R] = v;
        if (v > best) { best = v; bx = dx; by = dy; }
      }
    }
    if (best < REF_MIN_NCC) return null;
    if (Math.abs(bx) === R || Math.abs(by) === R) return null; // 탐색 범위 끝 → 신뢰 불가
    const c = best;
    const at = (dx, dy) => ncc[(dy + R) * side + dx + R];
    const par = (l, r) => {
      const den = l - 2 * c + r;
      return den < -1e-9 ? Math.max(-0.5, Math.min(0.5, (0.5 * (l - r)) / den)) : 0;
    };
    const subx = par(at(bx - 1, by), at(bx + 1, by));
    const suby = par(at(bx, by - 1), at(bx, by + 1));

    const cen = (P - 1 - ((P - 1) % 2)) / 2;
    const qiX = tix + cen, qiY = tiy + cen;
    const qjX = tjx + bx + subx + cen, qjY = tjy + by + suby + cen;
    const pIx = (qiX + 0.5) / si.rx - 0.5, pIy = (qiY + 0.5) / si.ry - 0.5;
    const pJx = (qjX + 0.5) / sj.rx - 0.5, pJy = (qjY + 0.5) / sj.ry - 0.5;
    const gI = refToGlobal(sti, pIx, pIy);
    const gJ = refToGlobal(stj, pJx, pJy);
    return {
      ci: [pIx - sti.cx, pIy - sti.cy],
      cj: [pJx - stj.cx, pJy - stj.cy],
      d: [gJ.x - gI.x, gJ.y - gI.y],
      w: best * best,
      ncc: best,
    };
  }

  /** 채택된 모든 쌍에서 겹치는 구역 곳곳의 패치 어긋남을 측정 */
  function measureAll(S, st, edges) {
    const out = [];
    for (const e of edges) {
      const si = S.get(e.i), sj = S.get(e.j);
      const sti = st.get(e.i), stj = st.get(e.j);
      const bi = refBBox(sti), bj = refBBox(stj);
      const x0 = Math.max(bi.x0, bj.x0), x1 = Math.min(bi.x1, bj.x1);
      const y0 = Math.max(bi.y0, bj.y0), y1 = Math.min(bi.y1, bj.y1);
      const PF = REF_PATCH / ((si.rx + sj.rx) / 2);
      if (x1 - x0 < PF * 1.1 || y1 - y0 < PF * 1.1) continue;
      const sp = Math.max(PF * 0.7, Math.sqrt(((x1 - x0) * (y1 - y0)) / REF_MAX_PATCH));
      for (let gy = y0 + PF / 2; gy <= y1 - PF / 2 + 1e-6; gy += sp) {
        for (let gx = x0 + PF / 2; gx <= x1 - PF / 2 + 1e-6; gx += sp) {
          const m = matchPatch(si, sj, sti, stj, gx, gy);
          if (m) { m.i = e.i; m.j = e.j; out.push(m); }
        }
      }
    }
    return out;
  }

  /** 측정 잔차 통계: 큰 이상치를 8px 로 잘라 계산한 제곱평균(rms)과 중앙값 */
  function residualStats(meas) {
    if (!meas.length) return { n: 0, rms: 0, median: 0 };
    let sw = 0, s2 = 0;
    const abs = [];
    for (const m of meas) {
      const r = Math.min(Math.hypot(m.d[0], m.d[1]), 8);
      sw += m.w; s2 += m.w * r * r;
      abs.push(Math.hypot(m.d[0], m.d[1]));
    }
    abs.sort((a, b) => a - b);
    return { n: meas.length, rms: Math.sqrt(s2 / sw), median: abs[abs.length >> 1] };
  }

  /**
   * 측정된 어긋남을 줄이도록 이미지별 변환을 갱신한다 (가우스-뉴턴 한 걸음, 이상치에 강한 재가중).
   * mode 'translate': 이동만, 'affine': 이동 + 2x2 행렬(회전/배율/기울임).
   * 기준 이미지(ref)는 고정. 변환 모델: 전체좌표 = P + M * (p - 중심)
   */
  function solveStep(st, group, ref, meas, mode) {
    const free = group.filter((g) => g !== ref);
    const vi = new Map(free.map((g, k) => [g, k]));
    const nv = mode === 'affine' ? 3 : 1;
    const m = free.length * nv;
    if (!m || !meas.length) return;
    const wrob = meas.map((q) => q.w);
    let sol = null;
    for (let iter = 0; iter < 4; iter++) {
      const Ax = new Float64Array(m * m), bx = new Float64Array(m);
      const Ay = new Float64Array(m * m), by = new Float64Array(m);
      const row = (A, b, axis, q, w) => {
        const coef = [];
        const add = (g, c, sign) => {
          const v = vi.get(g);
          if (v === undefined) return;
          if (nv === 1) coef.push([v, sign]);
          else {
            coef.push([v * 3, sign * c[0]]);
            coef.push([v * 3 + 1, sign * c[1]]);
            coef.push([v * 3 + 2, sign]);
          }
        };
        add(q.i, q.ci, 1);
        add(q.j, q.cj, -1);
        for (const [a, ca] of coef) {
          b[a] += w * ca * q.d[axis];
          for (const [c, cc] of coef) A[a * m + c] += w * ca * cc;
        }
      };
      meas.forEach((q, t) => { row(Ax, bx, 0, q, wrob[t]); row(Ay, by, 1, q, wrob[t]); });
      if (nv === 3) {
        const LAMBDA = 300; // 행렬이 단위행렬에서 쉽게 벗어나지 않도록 하는 약한 사전 분포
        for (const g of free) {
          const s = st.get(g);
          const v = vi.get(g) * 3;
          for (let k = 0; k < 2; k++) {
            Ax[(v + k) * m + v + k] += LAMBDA * LAMBDA;
            Ay[(v + k) * m + v + k] += LAMBDA * LAMBDA;
          }
          bx[v] += LAMBDA * LAMBDA * -(s.a - 1);
          bx[v + 1] += LAMBDA * LAMBDA * -s.b;
          by[v] += LAMBDA * LAMBDA * -s.c;
          by[v + 1] += LAMBDA * LAMBDA * -(s.d - 1);
        }
      }
      for (let k = 0; k < m; k++) { Ax[k * m + k] += 1e-6; Ay[k * m + k] += 1e-6; }
      const xs = solveDense(Float64Array.from(Ax), Float64Array.from(bx), m);
      const ys = solveDense(Float64Array.from(Ay), Float64Array.from(by), m);
      sol = { xs, ys };
      // 재가중: 현재 해에서의 잔차가 큰 측정은 영향을 줄인다
      meas.forEach((q, t) => {
        const val = (arr, axis) => {
          let r = -q.d[axis];
          const term = (g, c, sign) => {
            const v = vi.get(g);
            if (v === undefined) return;
            if (nv === 1) r += sign * arr[v];
            else r += sign * (arr[v * 3] * c[0] + arr[v * 3 + 1] * c[1] + arr[v * 3 + 2]);
          };
          term(q.i, q.ci, 1);
          term(q.j, q.cj, -1);
          return r;
        };
        const rx = val(xs, 0);
        const ry = val(ys, 1);
        const r = Math.hypot(rx, ry);
        wrob[t] = q.w / (1 + (r / 1.2) * (r / 1.2));
      });
    }
    for (const g of free) {
      const s = st.get(g);
      const v = vi.get(g);
      if (nv === 1) { s.px += sol.xs[v]; s.py += sol.ys[v]; }
      else {
        s.a += sol.xs[v * 3]; s.b += sol.xs[v * 3 + 1]; s.px += sol.xs[v * 3 + 2];
        s.c += sol.ys[v * 3]; s.d += sol.ys[v * 3 + 1]; s.py += sol.ys[v * 3 + 2];
      }
    }
  }

  function cloneStates(st) {
    const out = new Map();
    for (const [k, s] of st) out.set(k, Object.assign({}, s));
    return out;
  }

  /**
   * 기하 보정: 겹치는 구역 곳곳에서 패치 단위로 어긋남을 측정해
   *  (a) 이미지별 미세 평행 이동(소수 픽셀)과 (b) 회전/배율/기울임(어핀)을 구한다.
   * 평행 이동만으로는 맞지 않는 스캔(용지가 살짝 기울거나 늘어난 경우)에서 글자가 이중으로 보이는 문제를 줄인다.
   * 실제로 잔차가 줄어드는 모델만 채택하고, 이미 충분히 맞으면 아무것도 바꾸지 않는다.
   * @returns Map(index → {a,b,c,d,tx,ty}) (이미지 픽셀 좌표 → 전체 좌표)
   */
  function refineGeometry(images, masks, group, pos, edges, opts, tools) {
    const { log, label, onProgress } = tools;
    const maxDim = Math.max(...group.map((g) => Math.max(images[g].width, images[g].height)));
    const rs = Math.min(1, 1600 / maxDim);
    const coarseScale = Math.min(1, 360 / maxDim);
    const S = new Map();
    const st = new Map();
    for (const g of group) {
      const im = images[g];
      const w = Math.max(16, Math.round(im.width * rs));
      const h = Math.max(16, Math.round(im.height * rs));
      const r = Math.max(2, Math.round((HP_RADIUS * rs) / coarseScale));
      const gm = highPass(grayAndMask(im, w, h, masks[g]), w, h, r);
      S.set(g, { g: gm.gray, m: gm.mask, w, h, rx: w / im.width, ry: h / im.height });
      const cx = (im.width - 1) / 2;
      const cy = (im.height - 1) / 2;
      st.set(g, { a: 1, b: 0, c: 0, d: 1, cx, cy, fw: im.width, fh: im.height, px: pos.get(g).x + cx, py: pos.get(g).y + cy });
    }
    // 기준 이미지: 채택된 쌍이 가장 많은 이미지 (변환을 고정)
    const deg = new Map(group.map((g) => [g, 0]));
    for (const e of edges) { deg.set(e.i, deg.get(e.i) + 1); deg.set(e.j, deg.get(e.j) + 1); }
    const ref = group.slice().sort((a, b) => deg.get(b) - deg.get(a))[0];

    const fmt = (s) => `rms ${s.rms.toFixed(2)}px, 중앙값 ${s.median.toFixed(2)}px (측정 ${s.n}곳)`;
    onProgress(0.82, '위치를 정밀하게 보정하는 중…');
    let meas = measureAll(S, st, edges);
    const s0 = residualStats(meas);
    log('info', `[기하 보정] 패치 매칭으로 겹침 구역의 어긋남 측정 — 보정 전 ${fmt(s0)}, 기준 이미지 ${label(ref)}`);
    if (s0.n < 12) {
      log('warn', '[기하 보정] 측정 가능한 패치가 부족해 건너뜀 (겹침 구역에 무늬가 적거나 겹침이 좁음)');
      return null;
    }
    if (s0.rms < 0.5) {
      log('info', '[기하 보정] 이미 0.5px 이내로 맞아 있어 변경하지 않음');
      return null;
    }

    const st0 = cloneStates(st);
    // (a) 이동만 보정
    solveStep(st, group, ref, meas, 'translate');
    meas = measureAll(S, st, edges);
    solveStep(st, group, ref, meas, 'translate');
    meas = measureAll(S, st, edges);
    const sT = residualStats(meas);
    const stT = cloneStates(st);
    log('info', `[기하 보정] 이동만 보정 후 ${fmt(sT)}`);

    // (b) 어핀(회전/배율/기울임) 추가
    solveStep(st, group, ref, meas, 'affine');
    meas = measureAll(S, st, edges);
    solveStep(st, group, ref, meas, 'affine');
    meas = measureAll(S, st, edges);
    const sA = residualStats(meas);
    log('info', `[기하 보정] 회전/배율 포함 보정 후 ${fmt(sA)}`);

    let chosen = st0;
    let name = '보정 없음';
    if (sT.rms < s0.rms * 0.95) { chosen = stT; name = '이동만 보정'; }
    let dMax = 0;
    for (const s of st.values()) dMax = Math.max(dMax, Math.abs(s.a - 1), Math.abs(s.b), Math.abs(s.c), Math.abs(s.d - 1));
    if (sA.rms < Math.min(sT.rms, s0.rms) * 0.85 && dMax < 0.03) { chosen = st; name = '회전/배율 포함'; }
    else if (dMax >= 0.03) log('warn', `[기하 보정] 회전/배율 변화가 너무 커서(${dMax.toFixed(3)}) 채택하지 않음`);
    log('info', `[기하 보정] 채택: ${name}`);
    if (chosen === st0) return null;

    const result = new Map();
    for (const g of group) {
      const s = chosen.get(g);
      const o = st0.get(g);
      const m = { a: s.a, b: s.b, c: s.c, d: s.d, tx: s.px - s.a * s.cx - s.b * s.cy, ty: s.py - s.c * s.cx - s.d * s.cy };
      // 회전/배율 변화가 사실상 없는 이미지는 정수 평행 이동으로 두어 재표본화(흐려짐) 없이 원본 픽셀을 그대로 쓴다
      const pure = Math.abs(m.a - 1) < 2e-5 && Math.abs(m.b) < 2e-5 && Math.abs(m.c) < 2e-5 && Math.abs(m.d - 1) < 2e-5;
      if (pure) { m.a = 1; m.b = 0; m.c = 0; m.d = 1; m.tx = Math.round(m.tx); m.ty = Math.round(m.ty); }
      result.set(g, m);
      const rot = ((s.c - s.b) / 2) * (180 / Math.PI);
      const dx = s.px - o.px;
      const dy = s.py - o.py;
      if (name === '회전/배율 포함' || Math.hypot(dx, dy) > 0.3) {
        log('detail', `    ${label(g)}: 이동 보정 (${dx >= 0 ? '+' : ''}${dx.toFixed(2)}, ${dy >= 0 ? '+' : ''}${dy.toFixed(2)})px, 회전 ${rot.toFixed(3)}°, 배율 x${s.a.toFixed(4)} / y${s.d.toFixed(4)}, 기울임 ${(((s.b + s.c) / 2) * 100).toFixed(3)}%${g === ref ? ' (기준)' : ''}`);
      }
    }
    return result;
  }

  /* ----------------------------------------------------------- 메인 로직 */

  class UnionFind {
    constructor(n) { this.p = Array.from({ length: n }, (_, i) => i); }
    find(i) { while (this.p[i] !== i) { this.p[i] = this.p[this.p[i]]; i = this.p[i]; } return i; }
    union(a, b) {
      a = this.find(a); b = this.find(b);
      if (a === b) return false;
      this.p[a] = b;
      return true;
    }
  }

  /**
   * 이미지들 사이의 위치 관계를 구한다.
   * @param images [{width, height, data: Uint8ClampedArray(RGBA)}]
   * @returns {placements:[{index,x,y}], unmatched:[index], edges:[{i,j,sx,sy,ncc}], pairs:[...]}
   */
  const HP_RADIUS = 4; // 작은 해상도(최대 변 360px) 기준 고역 통과 반경
  const STRICT_MIN_SCORE = 0.5; // 일치도 기준(처음 0.75 → 0.675 → 0.6 → 0.5 로 완화). 이보다 낮은 일치는 같은 곳으로 보지 않는다

  function align(images, options) {
    const opts = options || {};
    const onProgress = opts.onProgress || function () {};
    const log = opts.onLog || function () {};
    // 일치도 기준: 기본 STRICT_MIN_SCORE(0.5). 화면의 슬라이더(options.minScore)로 바꿀 수 있다.
    const minScore = opts.minScore !== undefined ? opts.minScore : STRICT_MIN_SCORE;
    const n = images.length;
    const label = (k) => `#${k + 1}${images[k].name ? '(' + images[k].name + ')' : ''}`;
    const f2 = (v) => (v === null || v === undefined ? '-' : v.toFixed(3));
    const masks = opts.masks || images.map((im) => validMask(im, opts.removeBackground !== false, opts.bgThreshold || 235));
    const maxDim = Math.max(...images.map((im) => Math.max(im.width, im.height)));
    const coarseScale = Math.min(1, 360 / maxDim);
    const fineScale = Math.min(1, 4000 / maxDim);

    onProgress(0, '이미지를 분석하는 중…');
    log('info', `[정렬] 일치도 기준=${minScore}, 거친 탐색 배율=${coarseScale.toFixed(3)}, 정밀 탐색 배율=${fineScale.toFixed(3)}, 이미지 ${n}장 → 쌍 ${(n * (n - 1)) / 2}개 비교`);
    const preps = images.map((im, k) => {
      const w = Math.max(8, Math.round(im.width * coarseScale));
      const h = Math.max(8, Math.round(im.height * coarseScale));
      return prepare(highPass(grayAndMask(im, w, h, masks[k]), w, h, HP_RADIUS), w, h);
    });

    const pairs = [];
    const edges = [];
    const total = (n * (n - 1)) / 2;
    let done = 0;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        onProgress(0.02 + 0.8 * (done / total), `공통 영역 찾는 중… (${done + 1}/${total})`);
        done++;
        const t0 = Date.now();
        const diag = {};
        const coarse = coarseMatch(preps[i], preps[j], diag);
        if (!coarse) {
          let why;
          if (!preps[i].nValid || !preps[j].nValid) why = '유효(흰 여백 제외) 픽셀이 없는 이미지가 있음';
          else if (diag.overlapOk === 0) why = '겹침 크기 조건(이미지 변의 6% 이상)을 만족하는 위치가 없음';
          else if (diag.scored === 0) why = `겹침 후보 ${diag.overlapOk}곳 모두 탈락 (유효 면적 부족 ${diag.lowArea}, 단색/무늬 부족 ${diag.lowVar})`;
          else why = '후보를 점수화했지만 선택되지 않음';
          log('warn', `[쌍 ${label(i)} ↔ ${label(j)}] 겹치는 위치 후보 없음 → 제외. 원인: ${why}`);
          pairs.push({ i, j, ncc: null });
          continue;
        }
        const ratio = fineScale / coarseScale;
        const A = images[i];
        const B = images[j];
        const aw = Math.max(8, Math.round(A.width * fineScale));
        const ah = Math.max(8, Math.round(A.height * fineScale));
        const bw = Math.max(8, Math.round(B.width * fineScale));
        const bh = Math.max(8, Math.round(B.height * fineScale));
        const hpR = Math.max(2, Math.round(HP_RADIUS * ratio));
        const gmA = highPass(grayAndMask(A, aw, ah, masks[i]), aw, ah, hpR);
        const gmB = highPass(grayAndMask(B, bw, bh, masks[j]), bw, bh, hpR);
        const radius = Math.ceil(ratio) + 2;
        const fine = refineMatch(
          gmA.gray, gmA.mask, aw, ah, gmB.gray, gmB.mask, bw, bh,
          Math.round(coarse.sx * ratio), Math.round(coarse.sy * ratio), radius
        );
        const sx = Math.round(fine.sx / fineScale);
        const sy = Math.round(fine.sy / fineScale);
        const pair = { i, j, sx, sy, ncc: fine.ncc, score: fine.ncc * coarse.factor };
        pairs.push(pair);
        const accepted = pair.score >= minScore;
        if (accepted) edges.push(pair);

        const ow = Math.min(A.width, sx + B.width) - Math.max(0, sx);
        const oh = Math.min(A.height, sy + B.height) - Math.max(0, sy);
        const overlapOk = ow > 0 && oh > 0;
        pair.overlap = overlapOk ? { w: ow, h: oh } : null;
        const pct = (a, b) => (overlapOk ? Math.round((100 * a) / b) : 0);
        const drift = Math.round(Math.hypot(fine.sx - coarse.sx * ratio, fine.sy - coarse.sy * ratio) / fineScale);
        let line =
          `[쌍 ${label(i)} ↔ ${label(j)}] 이동(dx,dy)=(${sx},${sy})px, ` +
          `NCC=${f2(fine.ncc)}, 면적계수=${f2(coarse.factor)}, 점수=${f2(pair.score)} (기준 ${minScore}) → ${accepted ? '채택' : '거절'}`;
        if (overlapOk) {
          line += `, 겹침 ${ow}×${oh}px (${label(i)}의 가로 ${pct(ow, A.width)}%·세로 ${pct(oh, A.height)}%, ` +
            `${label(j)}의 가로 ${pct(ow, B.width)}%·세로 ${pct(oh, B.height)}%)`;
        }
        line += `, 정밀보정 이동 ${drift}px, 후보 ${diag.scored}곳, ${Date.now() - t0}ms`;
        log(accepted ? 'ok' : 'warn', line);
        if (!accepted) {
          const reasons = [];
          if (coarse.factor < 0.6) reasons.push(`겹치는 유효 면적이 작아 점수가 감점됨(면적계수 ${f2(coarse.factor)})`);
          if (fine.ncc < minScore) reasons.push(`겹침 부분의 상관(NCC ${f2(fine.ncc)})이 낮음 — 같은 장면이 아니거나 방향/배율/기울기가 다를 수 있음`);
          if (fine.ncc < 0) reasons.push('NCC 가 음수 — 서로 반대 방향(회전)이거나 무관한 이미지일 가능성');
          if (!reasons.length) reasons.push('점수가 기준에 조금 못 미침');
          log('detail', `    거절 원인: ${reasons.join(' / ')}`);
        } else if (drift > 6) {
          log('detail', `    주의: 거친 탐색과 정밀 보정의 차이가 ${drift}px 로 큼 — 반복 무늬 때문에 위치가 흔들렸을 수 있음`);
        }
      }
    }

    // 일치도가 높은 순서로 최대 신장 트리(Kruskal) 구성
    const uf = new UnionFind(n);
    const tree = Array.from({ length: n }, () => []);
    const used = [];
    const skippedEdges = [];
    edges.sort((a, b) => b.score - a.score);
    for (const e of edges) {
      if (uf.union(e.i, e.j)) {
        tree[e.i].push({ to: e.j, dx: e.sx, dy: e.sy });
        tree[e.j].push({ to: e.i, dx: -e.sx, dy: -e.sy });
        used.push(e);
        log('info', `[연결] ${label(e.i)} — ${label(e.j)} 점수 ${f2(e.score)} 로 연결`);
      } else {
        skippedEdges.push(e);
      }
    }
    const groups = new Map();
    for (let i = 0; i < n; i++) {
      const r = uf.find(i);
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r).push(i);
    }
    const main = [...groups.values()].sort((a, b) => b.length - a.length)[0];
    const pos = new Map([[main[0], { x: 0, y: 0 }]]);
    const queue = [main[0]];
    while (queue.length) {
      const cur = queue.shift();
      const p = pos.get(cur);
      for (const t of tree[cur]) {
        if (!pos.has(t.to)) {
          pos.set(t.to, { x: p.x + t.dx, y: p.y + t.dy });
          queue.push(t.to);
        }
      }
    }
    const unmatched = [];
    for (let i = 0; i < n; i++) if (!pos.has(i)) unmatched.push(i);
    let placements = main.map((index) => ({ index, x: pos.get(index).x, y: pos.get(index).y }));

    // 트리에 쓰이지 않은 채택 쌍(순환)은 위치가 서로 맞는지 검증 — 어긋나면 누적 오차/오매칭 의심
    for (const e of skippedEdges) {
      if (!pos.has(e.i) || !pos.has(e.j)) continue;
      const ex = pos.get(e.j).x - pos.get(e.i).x;
      const ey = pos.get(e.j).y - pos.get(e.i).y;
      const err = Math.round(Math.hypot(ex - e.sx, ey - e.sy));
      log(err > 3 ? 'warn' : 'detail',
        `[검증] ${label(e.i)} ↔ ${label(e.j)}: 직접 측정 (${e.sx},${e.sy}) vs 트리 경유 (${ex},${ey}) → 오차 ${err}px` +
        (err > 3 ? ' — 한쪽 매칭이 잘못됐거나 조각이 서로 다른 배율/기울기일 수 있음' : ''));
    }

    // 합치지 못한 이미지: 다른 이미지와의 최고 점수와 원인 추정
    for (const u of unmatched) {
      let best = null;
      for (const p of pairs) {
        if ((p.i !== u && p.j !== u) || p.ncc === null) continue;
        if (!best || p.score > best.score) best = p;
      }
      if (!best) {
        log('error', `[미결합] ${label(u)}: 다른 이미지와 겹치는 후보를 하나도 찾지 못함 (흰 여백 제외 후 남은 영역이 너무 작거나 무늬가 거의 없음)`);
      } else {
        const other = best.i === u ? best.j : best.i;
        log('error',
          `[미결합] ${label(u)}: 가장 가까운 후보는 ${label(other)} (점수 ${f2(best.score)}, NCC ${f2(best.ncc)}, 기준 ${minScore}). ` +
          (best.score >= minScore - 0.15
            ? '기준에 근접 — 겹침이 적거나 약간의 기울기/배율 차이일 가능성'
            : '점수가 많이 낮음 — 겹치는 부분이 없거나 방향(회전)이 다를 가능성'));
      }
    }
    // 전역 최소제곱 배치 + 기하(이동/회전/배율) 보정. 채택된 쌍이 있는 그룹에만 적용
    if (opts.refine !== false && main.length >= 2) {
      const gEdges = edges.filter((e) => pos.has(e.i) && pos.has(e.j));
      const lsPos = solveTranslations(main, gEdges, pos, log, label);
      const geo = refineGeometry(images, masks, main, lsPos, gEdges, opts, { log, label, onProgress });
      placements = main.map((index) => {
        if (geo) {
          const m = geo.get(index);
          return { index, x: Math.round(m.tx), y: Math.round(m.ty), m };
        }
        const p = lsPos.get(index);
        return { index, x: Math.round(p.x), y: Math.round(p.y) };
      });
    }

    log('info', `[정렬 결과] 사용 ${placements.length}장, 제외 ${unmatched.length}장, 연결 ${used.length}개`);
    for (const p of placements.slice().sort((a, b) => a.index - b.index)) {
      log('detail', `    ${label(p.index)} → 위치 (${p.x}, ${p.y})${p.m ? ' (어핀 변환 적용)' : ''}`);
    }
    log('data', 'PAIRS_JSON ' + JSON.stringify(pairs.map((p) => ({
      a: p.i + 1, b: p.j + 1,
      dx: p.sx === undefined ? null : p.sx, dy: p.sy === undefined ? null : p.sy,
      ncc: p.ncc === null ? null : +p.ncc.toFixed(4),
      score: p.score === undefined ? null : +p.score.toFixed(4),
      overlap: p.overlap || null,
      accepted: p.score !== undefined && p.score >= minScore,
    }))));
    return { placements, unmatched, edges: used, pairs };
  }

  /** 정렬 + 합성 */
  function stitch(images, options) {
    const opts = options || {};
    const onProgress = opts.onProgress || function () {};
    if (!images.length) throw new Error('이미지가 없습니다.');
    const log = opts.onLog || function () {};
    const tStart = Date.now();
    log('info', `[시작] 이미지 ${images.length}장, 흰 여백 제외=${opts.removeBackground !== false}, 흰색 보정=${opts.whitenPaper !== false}`);
    const masks = images.map((im, k) => {
      const m = validMask(im, opts.removeBackground !== false, opts.bgThreshold || 235);
      const st = imageStats(im, m);
      const name = im.name ? ` ${im.name}` : '';
      log('info', `[이미지 #${k + 1}]${name} ${im.width}×${im.height}px, 유효 영역 ${st.valid}% (가장자리와 이어진 흰 여백 ${100 - st.valid}% 제외), 평균 밝기 ${st.mean}, 어두운(<128) 픽셀 ${st.dark}%`);
      if (st.valid < 30) log('warn', `    경고: #${k + 1} 의 유효 영역이 ${st.valid}% 뿐입니다 — 대부분이 흰 여백으로 판정되어 매칭에 쓸 정보가 부족합니다`);
      if (st.dark < 1) log('warn', `    경고: #${k + 1} 은 거의 전체가 밝습니다 — 무늬가 적어 위치를 찾기 어렵습니다`);
      return m;
    });
    const withMasks = Object.assign({}, opts, { masks });
    let result;
    if (images.length === 1) {
      result = { placements: [{ index: 0, x: 0, y: 0 }], unmatched: [], edges: [], pairs: [] };
    } else {
      result = align(images, withMasks);
    }
    onProgress(0.85, '합성 준비 중…');
    const tCompose = Date.now();
    const composed = compose(images, result.placements, withMasks);
    log('info', `[합성] 결과 ${composed.width}×${composed.height}px (${result.placements.length}장 사용), 합성 ${Date.now() - tCompose}ms, 전체 ${Date.now() - tStart}ms`);
    if (result.unmatched.length) log('error', `[요약] 합치지 못한 이미지: ${result.unmatched.map((k) => '#' + (k + 1)).join(', ')}`);
    else log('ok', '[요약] 모든 이미지를 합쳤습니다');
    onProgress(1, '완료');
    return Object.assign(result, composed);
  }

  return { stitch, align, compose, sampleLanczos, grayAndMask, prepare, coarseMatch, refineMatch, fft2d, STRICT_MIN_SCORE };
});
