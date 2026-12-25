/* 글자 기준 수평 보정을 UI 스레드와 분리해서 실행하는 Web Worker */
importScripts('stitch-core.js', 'deskew.js');

self.onmessage = (e) => {
  const { image, maxPixels } = e.data;
  try {
    const { Deskew } = self;
    const skew = Deskew.estimateSkew(image);
    if (!skew.found || Math.abs(skew.angle) < Deskew.MIN_ANGLE) {
      self.postMessage({ type: 'done', skew, image: null });
      return;
    }
    const size = Deskew.rotatedSize(image.width, image.height, -skew.angle);
    if (size.width * size.height > maxPixels) {
      throw new Error(`보정한 이미지(${size.width} × ${size.height}px)가 너무 커서 만들 수 없습니다.`);
    }
    const out = Deskew.rotate(image, -skew.angle, (value) => self.postMessage({ type: 'progress', value }));
    self.postMessage({ type: 'done', skew, image: out }, [out.data.buffer]);
  } catch (err) {
    self.postMessage({ type: 'error', message: err && err.message ? err.message : String(err) });
  }
};
