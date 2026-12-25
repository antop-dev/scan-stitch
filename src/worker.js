/* 합성 계산을 UI 스레드와 분리해서 실행하는 Web Worker */
importScripts('stitch-core.js');

self.onmessage = (e) => {
  const { images, options } = e.data;
  try {
    const result = self.Stitch.stitch(
      images,
      Object.assign({}, options, {
        onProgress: (value, message) => self.postMessage({ type: 'progress', value, message }),
        onLog: (level, text) => self.postMessage({ type: 'log', level, text }),
      })
    );
    const summary = {
      type: 'done',
      width: result.width,
      height: result.height,
      data: result.data,
      placements: result.placements,
      unmatched: result.unmatched,
      edges: result.edges.map((x) => ({ i: x.i, j: x.j, sx: x.sx, sy: x.sy, ncc: x.ncc, score: x.score })),
    };
    self.postMessage(summary, [result.data.buffer]);
  } catch (err) {
    self.postMessage({ type: 'error', message: err && err.message ? err.message : String(err) });
  }
};
