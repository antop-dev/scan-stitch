/*
 * 스캔 색 보정 곡선 (의존성 없는 순수 JS)
 *
 * 일부 스캐너는 흰색과 검정은 중립인데 중간 톤의 파랑만 낮게 읽어 결과가 누렇게 보인다.
 * 화이트밸런스로는 고칠 수 없으므로 0 과 255 를 고정한 채 곡선으로 중간 톤만 옮긴다.
 *
 * UI(Vite 가 묶음)와 Node 테스트(require) 양쪽에서 사용한다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ColorAdjust = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 강도 100(%)일 때 지나는 점 [입력, 출력]. 실제 스캔본과 원본 이미지를 비교해 얻은 값
  const BLUE_POINTS = [[0, 0], [32, 60], [112, 130], [187, 187], [255, 255]];
  const SOFTEN_POINTS = [[0, 0], [32, 40], [210, 200], [255, 255]];
  const MIN_AMOUNT = -100;
  const MAX_AMOUNT = 200; // 이 범위에서는 두 곡선 모두 단조 증가한다(톤이 뒤집히지 않는다)

  /** 점들을 지나는 단조 3차 보간(Fritsch–Carlson). 꺾인 곳이 없어 그라데이션에 띠가 덜 생긴다 */
  function curve(points, amount) {
    const k = Math.min(MAX_AMOUNT, Math.max(MIN_AMOUNT, amount)) / 100;
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[0] + (p[1] - p[0]) * k);
    const n = xs.length;
    const slope = [];
    for (let i = 0; i < n - 1; i++) slope.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
    const m = [slope[0]];
    for (let i = 1; i < n - 1; i++) m.push((slope[i - 1] + slope[i]) / 2);
    m.push(slope[n - 2]);
    for (let i = 0; i < n - 1; i++) {
      const a = m[i] / slope[i];
      const b = m[i + 1] / slope[i];
      const s = a * a + b * b;
      if (s > 9) {
        const t = 3 / Math.sqrt(s);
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

  /**
   * 채널별 변환표(각 256칸).
   * blue: 중간 톤의 파랑 강도(%), soften: 대비 완화 강도(%). 대비는 색이 틀어지지 않게 세 채널에 똑같이 적용한다
   */
  function buildLuts({ blue, soften }) {
    const tone = curve(SOFTEN_POINTS, soften);
    const lift = curve(BLUE_POINTS, blue);
    const rg = new Uint8ClampedArray(256);
    const b = new Uint8ClampedArray(256);
    for (let i = 0; i < 256; i++) {
      rg[i] = tone(i);
      b[i] = lift(tone(i));
    }
    return { rg, b };
  }

  /** RGBA 픽셀에 변환표를 바로 적용한다 (알파는 그대로) */
  function applyLuts(data, { rg, b }) {
    for (let i = 0; i < data.length; i += 4) {
      data[i] = rg[data[i]];
      data[i + 1] = rg[data[i + 1]];
      data[i + 2] = b[data[i + 2]];
    }
  }

  return { buildLuts, applyLuts, MIN_AMOUNT, MAX_AMOUNT };
});
