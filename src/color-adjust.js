/*
 * 스캔 색 보정 (의존성 없는 순수 JS)
 *
 *  - 빨강/초록/파랑 곡선: 0 과 255 를 고정한 채 다섯 기준점의 출력값을 옮긴다. 흰색과 검정은 물들지 않는다.
 *  - matchCurves: 기준 이미지와 비슷해지는 곡선을 찾는다.
 *  - estimateCast: 결과가 뚜렷하게 누런지 짐작한다.
 *
 * UI(Vite 가 묶음)와 Node 테스트(require) 양쪽에서 사용한다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ColorAdjust = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const POINTS = [32, 80, 128, 176, 224]; // 곡선을 조절하는 입력값
  const KNOTS = [0, ...POINTS, 255];
  const CHANNELS = ['r', 'g', 'b'];
  // 누렇게 나온 스캔을 원본과 비교해 얻은 파랑 곡선 [입력, 출력]. reduceYellow 가 이 방향으로 조금씩 옮긴다
  const BLUE_POINTS = [[0, 0], [32, 60], [112, 130], [187, 187], [255, 255]];

  const identity = () => ({ r: POINTS.slice(), g: POINTS.slice(), b: POINTS.slice() });
  const isIdentity = (curves) => CHANNELS.every((c) => curves[c].every((v, i) => v === POINTS[i]));

  /** 점들을 지나는 단조 3차 보간(Fritsch–Carlson). 톤이 뒤집히지 않고, 꺾인 곳이 없어 띠가 덜 생긴다 */
  function interpolate(xs, ys) {
    const n = xs.length;
    const slope = [];
    for (let i = 0; i < n - 1; i++) slope.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
    const m = [slope[0]];
    for (let i = 1; i < n - 1; i++) m.push(slope[i - 1] * slope[i] > 0 ? (slope[i - 1] + slope[i]) / 2 : 0);
    m.push(slope[n - 2]);
    for (let i = 0; i < n - 1; i++) {
      if (slope[i] === 0) {
        m[i] = m[i + 1] = 0;
        continue;
      }
      const a = m[i] / slope[i];
      const b = m[i + 1] / slope[i];
      const q = a * a + b * b;
      if (q > 9) {
        const t = 3 / Math.sqrt(q);
        m[i] = t * a * slope[i];
        m[i + 1] = t * b * slope[i];
      }
    }
    return (x) => {
      let i = 0;
      while (i < n - 2 && x > xs[i + 1]) i++;
      const h = xs[i + 1] - xs[i];
      const t = (x - xs[i]) / h;
      const u = 1 - t;
      return (
        ys[i] * (1 + 2 * t) * u * u + h * m[i] * t * u * u +
        ys[i + 1] * t * t * (3 - 2 * t) - h * m[i + 1] * t * t * u
      );
    };
  }

  function lutOf(outputs) {
    const at = interpolate(KNOTS, [0, ...outputs, 255]);
    const lut = new Uint8ClampedArray(256);
    for (let i = 0; i < 256; i++) lut[i] = at(i);
    return lut;
  }

  /** 채널별 변환표(각 256칸) */
  function buildLuts(curves) {
    return { r: lutOf(curves.r), g: lutOf(curves.g), b: lutOf(curves.b) };
  }

  /** RGBA 픽셀에 변환표를 바로 적용한다 (알파는 그대로) */
  function applyLuts(data, { r, g, b }) {
    for (let i = 0; i < data.length; i += 4) {
      data[i] = r[data[i]];
      data[i + 1] = g[data[i + 1]];
      data[i + 2] = b[data[i + 2]];
    }
  }

  /** index 번째 기준점의 출력값을 바꾼다. 톤이 뒤집히지 않게 이웃한 점 사이로 제한한다 */
  function setPoint(outputs, index, value) {
    const lo = index ? outputs[index - 1] : 0;
    const hi = index < outputs.length - 1 ? outputs[index + 1] : 255;
    const next = outputs.slice();
    next[index] = Math.min(hi, Math.max(lo, Math.round(value)));
    return next;
  }

  /** 순서대로 커지도록, 0~255 를 벗어나지 않도록 다듬는다 */
  function monotone(outputs) {
    let prev = 0;
    return outputs.map((v) => (prev = Math.min(255, Math.max(prev, Math.round(v)))));
  }

  /** 파랑 곡선을 누런기가 빠지는 쪽으로 amount(1 = 기준 곡선만큼) 옮긴다 */
  function reduceYellow(curves, amount) {
    const target = interpolate(BLUE_POINTS.map((p) => p[0]), BLUE_POINTS.map((p) => p[1]));
    return { ...curves, b: monotone(curves.b.map((v, i) => v + (target(POINTS[i]) - POINTS[i]) * amount)) };
  }

  /* ---------------------------------------------------- 기준 이미지에 맞추기 */

  const MIN_ALIGN = 0.85; // 두 이미지를 같은 그림으로 보는 상관계수 (실측: 같은 상자 그림 0.97~0.98)
  const MIN_OVERLAP = 0.5;
  const MAX_SHIFT = 90; // 기준점을 옮기는 한도. 전혀 다른 그림을 골라도 색이 망가지지 않게 한다

  /** 채널별 Float32 평면으로 나누고 흐리게 한다 (인쇄 망점과 작은 어긋남을 무시하기 위해) */
  function planes({ width: w, height: h, data }, radius) {
    return [0, 1, 2].map((c) => {
      let a = new Float32Array(w * h);
      for (let i = 0; i < a.length; i++) a[i] = data[i * 4 + c];
      for (let pass = 0; pass < 2; pass++) {
        a = blurLines(a, w, h, radius, 1, w);
        a = blurLines(a, h, w, radius, w, 1);
      }
      return a;
    });
  }

  function blurLines(src, len, lines, r, step, lineStep) {
    const out = new Float32Array(src.length);
    for (let l = 0; l < lines; l++) {
      const base = l * lineStep;
      for (let i = 0; i < len; i++) {
        let sum = 0;
        let n = 0;
        for (let k = Math.max(0, i - r); k <= Math.min(len - 1, i + r); k++, n++) sum += src[base + k * step];
        out[base + i * step] = sum / n;
      }
    }
    return out;
  }

  const grayOf = ([r, g, b]) => r.map((v, i) => (v + g[i] + b[i]) / 3);

  /** (u, v: 0~1) 위치의 쌍선형 표본. 밖이면 -1 */
  function sampler(w, h) {
    return (plane, u, v) => {
      const x = u * w - 0.5;
      const y = v * h - 0.5;
      if (x < 0 || y < 0 || x > w - 1 || y > h - 1) return -1;
      const x0 = Math.min(w - 2, Math.floor(x));
      const y0 = Math.min(h - 2, Math.floor(y));
      const fx = x - x0;
      const fy = y - y0;
      const p = y0 * w + x0;
      return (
        (plane[p] * (1 - fx) + plane[p + 1] * fx) * (1 - fy) + (plane[p + w] * (1 - fx) + plane[p + w + 1] * fx) * fy
      );
    };
  }

  /**
   * 결과 이미지 전체가 기준 이미지의 어느 사각형 [x0,y0,x1,y1](비율)에 해당하는지 찾는다.
   * 전체끼리 맞댄 상태에서 시작해 상관계수가 커지는 쪽으로 이동/배율을 조금씩 바꾼다
   */
  function alignRect(gray, w, h, refGray, rw, rh) {
    const at = sampler(rw, rh);
    const score = ([x0, y0, x1, y1], stride) => {
      if (x1 - x0 < 0.3 || y1 - y0 < 0.3) return -1;
      let n = 0, total = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
      for (let y = 0; y < h; y += stride) {
        const v = y0 + ((y + 0.5) / h) * (y1 - y0);
        for (let x = 0; x < w; x += stride) {
          total++;
          const b = at(refGray, x0 + ((x + 0.5) / w) * (x1 - x0), v);
          if (b < 0) continue;
          const a = gray[y * w + x];
          n++;
          sa += a; sb += b; saa += a * a; sbb += b * b; sab += a * b;
        }
      }
      if (n < total * MIN_OVERLAP) return -1;
      const den = Math.sqrt((saa - (sa * sa) / n) * (sbb - (sb * sb) / n));
      return den > 1e-6 ? (sab - (sa * sb) / n) / den : -1;
    };
    const MOVES = [[1, 0, 1, 0], [0, 1, 0, 1], [1, 0, 0, 0], [0, 0, 1, 0], [0, 1, 0, 0], [0, 0, 0, 1], [-1, -1, 1, 1]];
    let rect = [0, 0, 1, 1];
    let best = -1;
    for (const step of [0.06, 0.03, 0.015, 0.007, 0.003, 0.0015]) {
      const stride = step > 0.01 ? 3 : 2;
      best = score(rect, stride);
      for (let round = 0, moved = true; moved && round < 20; round++) {
        moved = false;
        for (const move of MOVES) {
          for (const dir of [step, -step]) {
            const next = rect.map((v, i) => v + move[i] * dir);
            const s = score(next, stride);
            if (s > best + 1e-6) {
              rect = next;
              best = s;
              moved = true;
            }
          }
        }
      }
    }
    return { rect, score: best };
  }

  /** x -> y 표본들에 가장 잘 맞는 기준점 출력값. 서로 다른 로고 같은 이상값은 반복 가중으로 무시한다 */
  function fitCurve(xs, ys) {
    const n = POINTS.length;
    let shift = new Array(n).fill(0);
    for (let iter = 0; iter < 8; iter++) {
      const A = Array.from({ length: n }, () => new Array(n + 1).fill(0));
      let weight = 0;
      for (let i = 0; i < xs.length; i++) {
        const x = xs[i];
        let k = 0;
        while (k < KNOTS.length - 2 && x > KNOTS[k + 1]) k++;
        const t = (x - KNOTS[k]) / (KNOTS[k + 1] - KNOTS[k]);
        const p = k - 1; // 왼쪽 기준점 번호 (-1 과 n 은 고정된 0, 255)
        const d = ys[i] - x;
        const now = (p >= 0 ? shift[p] * (1 - t) : 0) + (p + 1 < n ? shift[p + 1] * t : 0);
        const w = 1 / Math.max(4, Math.abs(d - now));
        weight += w;
        if (p >= 0) {
          A[p][p] += w * (1 - t) * (1 - t);
          A[p][n] += w * (1 - t) * d;
        }
        if (p + 1 < n) {
          A[p + 1][p + 1] += w * t * t;
          A[p + 1][n] += w * t * d;
        }
        if (p >= 0 && p + 1 < n) {
          A[p][p + 1] += w * t * (1 - t);
          A[p + 1][p] += w * t * (1 - t);
        }
      }
      // 해당 밝기의 픽셀이 거의 없는 기준점은 이웃을 따라가게 한다
      const tie = weight * 0.005;
      for (let i = 0; i < n; i++) {
        A[i][i] += tie * 0.1 + 1e-9;
        if (i + 1 < n) {
          A[i][i] += tie;
          A[i + 1][i + 1] += tie;
          A[i][i + 1] -= tie;
          A[i + 1][i] -= tie;
        }
      }
      shift = solve(A);
    }
    return monotone(shift.map((d, i) => POINTS[i] + Math.min(MAX_SHIFT, Math.max(-MAX_SHIFT, d))));
  }

  /** 가우스 소거 (대칭 양의 정부호라 피벗이 필요 없다) */
  function solve(A) {
    const n = A.length;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const f = A[j][i] / A[i][i];
        for (let k = i; k <= n; k++) A[j][k] -= f * A[i][k];
      }
    }
    const x = new Array(n).fill(0);
    for (let i = n - 1; i >= 0; i--) {
      let v = A[i][n];
      for (let k = i + 1; k < n; k++) v -= A[i][k] * x[k];
      x[i] = v / A[i][i];
    }
    return x;
  }

  /**
   * image 를 reference 와 비슷하게 만드는 곡선을 찾는다 (둘 다 축소본 {width,height,data}).
   * 같은 그림이면 같은 위치끼리 비교하고(aligned), 아니면 채널별 밝기 분포를 맞춘다.
   * before/after: 보정 전후의 평균 색 차이(0~255). 나아지지 않으면 곡선을 바꾸지 않는다
   */
  function matchCurves(image, reference) {
    const src = planes(image, 2);
    const ref = planes(reference, 2);
    const { width: w, height: h } = image;
    const { rect, score } = alignRect(grayOf(src), w, h, grayOf(ref), reference.width, reference.height);
    const aligned = score >= MIN_ALIGN;
    let pairs;
    if (aligned) {
      const at = sampler(reference.width, reference.height);
      pairs = src.map(() => ({ xs: [], ys: [] }));
      for (let y = 0; y < h; y++) {
        const v = rect[1] + ((y + 0.5) / h) * (rect[3] - rect[1]);
        for (let x = 0; x < w; x++) {
          const u = rect[0] + ((x + 0.5) / w) * (rect[2] - rect[0]);
          if (at(ref[0], u, v) < 0) continue;
          for (let c = 0; c < 3; c++) {
            pairs[c].xs.push(src[c][y * w + x]);
            pairs[c].ys.push(at(ref[c], u, v));
          }
        }
      }
    } else {
      const quantiles = (plane) => {
        const sorted = plane.slice().sort();
        return Array.from({ length: 200 }, (_, i) => sorted[Math.floor(((i + 0.5) / 200) * sorted.length)]);
      };
      pairs = src.map((plane, c) => ({ xs: quantiles(plane), ys: quantiles(ref[c]) }));
    }
    const curves = {};
    CHANNELS.forEach((name, c) => (curves[name] = fitCurve(pairs[c].xs, pairs[c].ys)));
    const error = (of) => {
      let sum = 0;
      CHANNELS.forEach((name, c) => {
        const lut = lutOf(of[name]);
        const { xs, ys } = pairs[c];
        let part = 0;
        for (let i = 0; i < xs.length; i++) part += Math.abs(lut[Math.round(xs[i])] - ys[i]);
        sum += part / xs.length;
      });
      return sum / 3;
    };
    const before = error(identity());
    const after = error(curves);
    if (after > before - 0.1) return { curves: identity(), aligned, score, before, after: before };
    return { curves, aligned, score, before, after };
  }

  // 누런기 판단 기준. 실측 치우침(중앙값): 원본 그림 +10, 약하게 누런 스캔 -4.5, 그보다 조금 더 누런 것 -9.5.
  // 약한 누런기는 따뜻한 색의 그림과 구별할 수 없으므로 뚜렷한 것만 알린다
  const CAST_SHIFT = -8;
  const CAST_MIN_SHARE = 0.02; // 회색 계열 픽셀이 이보다 적으면 판단하지 않는다
  const CAST_MAX_BLUE = 0.3; // 회색 계열 중 푸른 쪽이 이보다 많으면 전체가 치우친 것이 아니다

  /**
   * 회색 계열 중간 톤이 노란 쪽으로 치우쳤는지 본다 (RGBA 픽셀, 축소본을 넣는다).
   * shift: B - (R+G)/2 의 중앙값, share: 회색 계열 픽셀의 비율
   */
  function estimateCast(data) {
    const RANGE = 40;
    const hist = new Uint32Array(RANGE * 4 + 1); // 0.5 단위
    let count = 0;
    let blue = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const luma = (r + g + b) / 3;
      const d = b - (r + g) / 2;
      if (luma < 30 || luma > 200 || Math.abs(r - g) > 8 || Math.abs(d) > RANGE) continue;
      hist[(d + RANGE) * 2]++;
      count++;
      if (d > 0) blue++;
    }
    const share = data.length ? count / (data.length / 4) : 0;
    let shift = 0;
    for (let k = 0, sum = 0; count && k < hist.length; k++) {
      sum += hist[k];
      if (sum * 2 >= count) {
        shift = k / 2 - RANGE;
        break;
      }
    }
    const yellow = share >= CAST_MIN_SHARE && shift <= CAST_SHIFT && blue / count <= CAST_MAX_BLUE;
    return { yellow, shift, share };
  }

  return {
    POINTS, identity, isIdentity, buildLuts, applyLuts, setPoint, reduceYellow, matchCurves, estimateCast,
  };
});
