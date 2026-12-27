const test = require('node:test');
const assert = require('node:assert');
const Color = require('../src/color-adjust.js');

test('강도 0 이면 픽셀이 그대로다', () => {
  const { rg, b } = Color.buildLuts({ blue: 0, soften: 0 });
  for (let i = 0; i < 256; i++) {
    assert.strictEqual(rg[i], i);
    assert.strictEqual(b[i], i);
  }
});

test('파랑 보정 100% 는 기준점을 지나고 빨강/초록은 건드리지 않는다', () => {
  const { rg, b } = Color.buildLuts({ blue: 100, soften: 0 });
  assert.deepStrictEqual([0, 32, 112, 187, 255].map((i) => b[i]), [0, 60, 130, 187, 255]);
  for (let i = 0; i < 256; i++) assert.strictEqual(rg[i], i);
  for (let i = 187; i < 256; i++) assert.ok(Math.abs(b[i] - i) <= 3, `밝은 톤이 물듦: ${i} -> ${b[i]}`);
});

test('어떤 강도에서도 톤이 뒤집히지 않고 검정과 흰색은 고정된다', () => {
  for (let blue = Color.MIN_AMOUNT; blue <= Color.MAX_AMOUNT; blue += 25) {
    for (let soften = Color.MIN_AMOUNT; soften <= Color.MAX_AMOUNT; soften += 25) {
      for (const lut of Object.values(Color.buildLuts({ blue, soften }))) {
        assert.strictEqual(lut[0], 0);
        assert.strictEqual(lut[255], 255);
        for (let i = 1; i < 256; i++) assert.ok(lut[i] >= lut[i - 1], `blue=${blue} soften=${soften} i=${i}`);
      }
    }
  }
});

test('applyLuts 는 채널별로 적용하고 알파는 그대로 둔다', () => {
  const px = new Uint8ClampedArray([32, 210, 32, 77]);
  Color.applyLuts(px, Color.buildLuts({ blue: 100, soften: 0 }));
  assert.deepStrictEqual([...px], [32, 210, 60, 77]);
  const gray = new Uint8ClampedArray([32, 32, 32, 255]);
  Color.applyLuts(gray, Color.buildLuts({ blue: 0, soften: 100 }));
  assert.deepStrictEqual([...gray], [40, 40, 40, 255]);
});
