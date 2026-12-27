const test = require('node:test');
const assert = require('node:assert');
const Color = require('../src/color-adjust.js');

const LUT0 = Array.from({ length: 256 }, (_, i) => i);

test('처음 곡선은 픽셀을 그대로 둔다', () => {
  assert.ok(Color.isIdentity(Color.identity()));
  for (const lut of Object.values(Color.buildLuts(Color.identity()))) assert.deepStrictEqual([...lut], LUT0);
});

test('곡선은 기준점을 지나고 다른 채널은 건드리지 않는다', () => {
  const { r, g, b } = Color.buildLuts({ ...Color.identity(), r: [40, 90, 120, 170, 200] });
  assert.deepStrictEqual([0, ...Color.POINTS, 255].map((i) => r[i]), [0, 40, 90, 120, 170, 200, 255]);
  assert.deepStrictEqual([...g], LUT0);
  assert.deepStrictEqual([...b], LUT0);
});

test('어떤 곡선도 톤이 뒤집히지 않고 검정과 흰색은 고정된다', () => {
  let seed = 3;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const cases = [[0, 0, 0, 0, 0], [255, 255, 255, 255, 255], [0, 0, 128, 128, 255]];
  for (let k = 0; k < 300; k++) cases.push(Array.from({ length: 5 }, () => Math.round(rand() * 255)).sort((a, b) => a - b));
  for (const c of cases) {
    const { r } = Color.buildLuts({ r: c, g: c, b: c });
    assert.strictEqual(r[0], 0);
    assert.strictEqual(r[255], 255);
    for (let i = 1; i < 256; i++) assert.ok(r[i] >= r[i - 1], `${c} i=${i}`);
  }
});

test('setPoint 는 이웃한 점을 넘지 않는다', () => {
  const c = Color.POINTS.slice();
  assert.deepStrictEqual(Color.setPoint(c, 1, 100.4), [32, 100, 128, 176, 224]);
  assert.deepStrictEqual(Color.setPoint(c, 1, 500), [32, 128, 128, 176, 224]);
  assert.deepStrictEqual(Color.setPoint(c, 0, -9), [0, 80, 128, 176, 224]);
  assert.deepStrictEqual(c, Color.POINTS.slice());
});

test('applyLuts 는 채널별로 적용하고 알파는 그대로 둔다', () => {
  const px = new Uint8ClampedArray([32, 80, 128, 77]);
  Color.applyLuts(px, Color.buildLuts({ r: [40, 80, 128, 176, 224], g: [32, 70, 128, 176, 224], b: [32, 80, 140, 176, 224] }));
  assert.deepStrictEqual([...px], [40, 70, 140, 77]);
});

/** 매끄러운 무늬 그림. u, v(0~1) 로 정하므로 크기나 잘라낸 범위가 달라도 같은 그림을 만들 수 있다 */
function picture(w, h, [x0, y0, x1, y1] = [0, 0, 1, 1], seed = 0) {
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = x0 + ((x + 0.5) / w) * (x1 - x0);
    const v = y0 + ((y + 0.5) / h) * (y1 - y0);
    const wave = (a, b, c) => 127 + 120 * Math.sin(a * (1 + seed) * u + c) * Math.cos((b * v) / (1 + seed) + 5 * seed * u + c * 2);
    data.set([wave(9, 7, 0.3), wave(11, 6, 0.9), wave(8, 10, 0.5)], (y * w + x) * 4);
  }
  return { width: w, height: h, data };
}

const TRUE_CURVES = { r: [24, 72, 118, 162, 208], g: [32, 80, 128, 176, 224], b: [50, 96, 138, 180, 225] };

function near(got, want, tol) {
  for (const c of ['r', 'g', 'b']) got[c].forEach((v, i) => assert.ok(Math.abs(v - want[c][i]) <= tol, `${c}: ${got[c]} / ${want[c]}`));
}

test('matchCurves 는 기준 이미지를 만든 곡선을 되찾는다 (크기와 잘린 범위가 달라도)', () => {
  const ref = picture(300, 200);
  Color.applyLuts(ref.data, Color.buildLuts(TRUE_CURVES));
  for (const image of [picture(240, 160), picture(260, 170, [0.05, 0.04, 0.97, 0.93])]) {
    const m = Color.matchCurves(image, ref);
    assert.ok(m.aligned, `상관 ${m.score}`);
    assert.ok(m.after < m.before / 3, `${m.before} -> ${m.after}`);
    near(m.curves, TRUE_CURVES, 5);
  }
});

test('matchCurves 는 일부가 다른 그림(바뀐 로고)이어도 휘둘리지 않는다', () => {
  const ref = picture(300, 200);
  Color.applyLuts(ref.data, Color.buildLuts(TRUE_CURVES));
  for (let y = 150; y < 190; y++) for (let x = 240; x < 290; x++) ref.data.set([230, 20, 30], (y * 300 + x) * 4);
  const m = Color.matchCurves(picture(300, 200), ref);
  assert.ok(m.aligned);
  near(m.curves, TRUE_CURVES, 6);
});

test('matchCurves 는 같은 이미지면 바꾸지 않고, 다른 그림이면 aligned=false 로 알린다', () => {
  assert.ok(Color.isIdentity(Color.matchCurves(picture(200, 150), picture(200, 150)).curves));
  const other = Color.matchCurves(picture(200, 150), picture(200, 150, [0, 0, 1, 1], 1));
  assert.strictEqual(other.aligned, false, `상관 ${other.score}`);
  const flat = { width: 50, height: 40, data: new Uint8ClampedArray(50 * 40 * 4).fill(128) };
  const m = Color.matchCurves(picture(200, 150), flat); // 무늬 없는 단색도 오류 없이 처리한다
  assert.strictEqual(m.aligned, false);
  for (const c of Object.values(m.curves)) assert.ok(c.every((v) => Number.isFinite(v)));
});

/** 밝기가 고르게 퍼진 픽셀들. tint(밝기) 로 [r,g,b] 를 정한다 */
function pixels(tint) {
  const data = new Uint8ClampedArray(10000 * 4).fill(255);
  for (let i = 0; i < 10000; i++) data.set(tint(i % 256, i), i * 4);
  return data;
}

test('estimateCast 는 회색이 노란 쪽으로 뚜렷하게 치우친 이미지만 누렇다고 본다', () => {
  const yellow = Color.estimateCast(pixels((v) => [v, v, v - 15]));
  assert.strictEqual(yellow.yellow, true);
  assert.strictEqual(yellow.shift, -15);
  assert.strictEqual(Color.estimateCast(pixels((v) => [v, v, v])).yellow, false);
  assert.strictEqual(Color.estimateCast(pixels((v) => [v, v, v + 15])).yellow, false);
  assert.strictEqual(Color.estimateCast(pixels((v) => [v, v, v - 4])).yellow, false);
});

test('estimateCast 는 진한 노란 그림이나 회색이 거의 없는 이미지를 누런기로 보지 않는다', () => {
  assert.strictEqual(Color.estimateCast(pixels(() => [230, 200, 20])).yellow, false);
  assert.strictEqual(Color.estimateCast(pixels((v, i) => (i % 100 ? [255, 255, 255] : [120, 120, 100]))).yellow, false);
  assert.strictEqual(Color.estimateCast(pixels((v, i) => (i % 5 < 3 ? [v, v, v - 15] : [v, v, v + 10]))).yellow, false);
  assert.strictEqual(Color.estimateCast(new Uint8ClampedArray(0)).yellow, false);
});

test('누런 이미지는 색보정을 적용하면 더 이상 누렇다고 보지 않는다', () => {
  const data = pixels((v) => [v, v, v - 12]);
  assert.strictEqual(Color.estimateCast(data).yellow, true);
  Color.applyLuts(data, Color.buildLuts(Color.reduceYellow(Color.identity(), 1)));
  assert.strictEqual(Color.estimateCast(data).yellow, false);
});
