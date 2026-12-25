const test = require('node:test');
const assert = require('node:assert');
const Deskew = require('../src/deskew.js');

function rng(seed) {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

/** 획(세로/가로 막대)으로 만든 글자들이 줄지어 있는 페이지. invert 면 어두운 바탕에 밝은 글자 */
function makePage(w, h, invert) {
  const r = rng(7);
  const bg = invert ? 40 : 245;
  const ink = invert ? 235 : 30;
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let i = 0; i < w * h; i++) data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = bg;
  const rect = (x0, y0, rw, rh) => {
    for (let y = y0; y < y0 + rh; y++) for (let x = x0; x < x0 + rw; x++) {
      const p = (y * w + x) * 4;
      data[p] = data[p + 1] = data[p + 2] = ink;
    }
  };
  for (let y = 120; y < h - 140; y += 34) {
    const end = w - 120 - Math.floor(r() * 250);
    for (let x = 120; x < end; x += 20) {
      if (r() < 0.18) continue; // 띄어쓰기
      rect(x, y, 3, 18);
      rect(x, y + Math.floor(r() * 3) * 7, 14, 3);
      if (r() < 0.5) rect(x + 11, y, 3, 18);
    }
  }
  return { width: w, height: h, data };
}

for (const invert of [false, true]) {
  for (const deg of [0, 0.4, -1.7, 6, -12]) {
    test(`글줄 기울기 ${deg}°를 찾아 수평으로 되돌린다${invert ? ' (밝은 글자)' : ''}`, () => {
      const page = makePage(900, 1100, invert);
      const img = deg ? Deskew.rotate(page, deg) : page;
      const s = Deskew.estimateSkew(img);
      assert.ok(s.found, JSON.stringify(s));
      assert.ok(Math.abs(s.angle - deg) < 0.1, `추정 ${s.angle}`);
      const after = Deskew.estimateSkew(Deskew.rotate(img, -s.angle));
      assert.ok(after.found && Math.abs(after.angle) < 0.1, `보정 후 ${after.angle}`);
    });
  }
}

test('글자가 없는 이미지는 보정하지 않는다', () => {
  const blank = { width: 600, height: 600, data: new Uint8ClampedArray(600 * 600 * 4).fill(255) };
  assert.strictEqual(Deskew.estimateSkew(blank).found, false);
  const r = rng(3);
  const noise = { width: 900, height: 900, data: new Uint8ClampedArray(900 * 900 * 4).fill(255) };
  for (let i = 0; i < 500; i++) {
    const x0 = Math.floor(r() * 880), y0 = Math.floor(r() * 880), s = 4 + Math.floor(r() * 14);
    for (let y = y0; y < y0 + s; y++) for (let x = x0; x < x0 + s; x++) noise.data.fill(0, (y * 900 + x) * 4, (y * 900 + x) * 4 + 3);
  }
  const s = Deskew.estimateSkew(noise);
  assert.strictEqual(s.found, false, JSON.stringify(s));
});

test('돌린 결과는 잘리지 않게 넓어지고 빈 모서리는 흰색이다', () => {
  const img = { width: 200, height: 100, data: new Uint8ClampedArray(200 * 100 * 4) };
  const out = Deskew.rotate(img, 10);
  assert.deepStrictEqual({ width: out.width, height: out.height }, Deskew.rotatedSize(200, 100, 10));
  assert.ok(out.width > 200 && out.height > 100);
  assert.deepStrictEqual([...out.data.slice(0, 4)], [255, 255, 255, 255]);
  const c = ((out.height >> 1) * out.width + (out.width >> 1)) * 4;
  assert.deepStrictEqual([...out.data.slice(c, c + 3)], [0, 0, 0]);
});
