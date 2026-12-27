import type { Item } from '@/types'

export const IMAGE_NAME = /\.(png|jpe?g|bmp|tiff?|webp)$/i
export const MAX_CANVAS_PIXELS = 16384 * 16384

export function formatSize(bytes: number) {
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' KB'
  return (bytes / 1024 / 1024).toFixed(1) + ' MB'
}

export function guessMime(name: string) {
  const ext = (name.split('.').pop() || '').toLowerCase()
  const map: Record<string, string> = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', bmp: 'image/bmp',
    webp: 'image/webp', tif: 'image/tiff', tiff: 'image/tiff',
  }
  return map[ext] || ''
}

/** 이미지를 item.rotation 만큼 돌린 상태로 캔버스에 그린다 */
async function rotatedCanvas(item: Pick<Item, 'blob' | 'rotation'>) {
  const bmp = await createImageBitmap(item.blob)
  const turn = ((item.rotation % 360) + 360) % 360
  const swap = turn === 90 || turn === 270
  const w = swap ? bmp.height : bmp.width
  const h = swap ? bmp.width : bmp.height
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, w, h)
  ctx.translate(w / 2, h / 2)
  ctx.rotate((turn * Math.PI) / 180)
  ctx.drawImage(bmp, -bmp.width / 2, -bmp.height / 2)
  bmp.close()
  return { canvas, ctx }
}

/** RGBA 픽셀을 읽는다 (item.rotation 이 있으면 돌린 상태로) */
export async function loadImageData(item: Pick<Item, 'blob' | 'rotation'>) {
  const { canvas, ctx } = await rotatedCanvas(item)
  const { width, height, data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
  canvas.width = canvas.height = 0
  return { width, height, data }
}

/** 저장용 파일 내용. 돌리지 않았고 형식도 같으면 받은 원본 바이트를 그대로 쓴다 */
export async function encodeItem(item: Item, type: 'image/png' | 'image/jpeg') {
  if (item.rotation % 360 === 0 && item.blob.type === type) return item.blob
  const { canvas } = await rotatedCanvas(item)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.95))
  canvas.width = canvas.height = 0
  if (!blob) throw new Error('이미지를 인코딩하지 못했습니다.')
  return blob
}

/** 색을 판단하는 데 쓸 축소본의 RGBA 픽셀. 큰 이미지를 모두 읽지 않아도 되고 망점 잡음도 줄어든다 */
export function shrunkPixels(src: HTMLCanvasElement | ImageBitmap, maxDim: number) {
  const k = Math.min(1, maxDim / Math.max(src.width, src.height))
  const small = document.createElement('canvas')
  small.width = Math.max(2, Math.round(src.width * k))
  small.height = Math.max(2, Math.round(src.height * k))
  const ctx = small.getContext('2d', { willReadFrequently: true })!
  ctx.fillStyle = '#fff' // 투명한 부분은 흰 종이로 본다
  ctx.fillRect(0, 0, small.width, small.height)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(src, 0, 0, small.width, small.height)
  const { width, height, data } = ctx.getImageData(0, 0, small.width, small.height)
  small.width = small.height = 0
  return { width, height, data }
}

/** 바이큐빅(Catmull-Rom) 커널: 삼각 필터보다 윤곽이 또렷하고, 면적 평균보다 망점이 덜 남는다 */
function cubic(d: number) {
  if (d < 1) return (1.5 * d - 2.5) * d * d + 1
  if (d < 2) return ((-0.5 * d + 2.5) * d - 4) * d + 2
  return 0
}

/** 출력 픽셀마다 참조할 원본 구간과 가중치 (축소할 때는 배율만큼 커널 폭을 넓힌다) */
function cubicWeights(srcLen: number, outLen: number) {
  const scale = srcLen / outLen
  const stretch = Math.max(1, scale)
  const radius = 2 * stretch
  return Array.from({ length: outLen }, (_, i) => {
    const center = (i + 0.5) * scale
    const start = Math.max(0, Math.floor(center - radius))
    const end = Math.min(srcLen, Math.ceil(center + radius))
    const weights = new Float32Array(end - start)
    let sum = 0
    for (let s = start; s < end; s++) {
      const v = cubic(Math.abs(s + 0.5 - center) / stretch)
      weights[s - start] = v
      sum += v
    }
    for (let k = 0; k < weights.length; k++) weights[k] /= sum
    return { start, weights }
  })
}

const RESAMPLE_ROWS = 64 // 한 번에 만드는 출력 행 수 (큰 이미지의 메모리 사용량 제한)

/**
 * 고품질 리샘플링. 원본의 모든 픽셀을 가중 평균한다.
 * 캔버스 drawImage 는 imageSmoothingQuality 가 'high' 여도 축소할 때 평균 범위가 좁아
 * 인쇄물의 망점이 얼룩(모아레)으로 남으므로 쓰지 않는다.
 */
export function resampled(src: HTMLCanvasElement, nw: number, nh: number) {
  const out = document.createElement('canvas')
  out.width = nw
  out.height = nh
  const from = src.getContext('2d')!
  const to = out.getContext('2d')!
  const cols = cubicWeights(src.width, nw)
  const rows = cubicWeights(src.height, nh)
  const stride = nw * 4

  for (let top = 0; top < nh; top += RESAMPLE_ROWS) {
    const count = Math.min(RESAMPLE_ROWS, nh - top)
    const last = rows[top + count - 1]
    const y0 = rows[top].start
    const srcRows = last.start + last.weights.length - y0
    const data = from.getImageData(0, y0, src.width, srcRows).data

    // 가로 방향 (투명한 픽셀의 색이 섞이지 않도록 알파를 곱해 더한다)
    const tmp = new Float32Array(srcRows * stride)
    for (let y = 0; y < srcRows; y++) {
      const line = y * src.width * 4
      for (let x = 0; x < nw; x++) {
        const { start, weights } = cols[x]
        let r = 0, g = 0, b = 0, a = 0
        for (let k = 0, p = line + start * 4; k < weights.length; k++, p += 4) {
          const wa = weights[k] * data[p + 3]
          r += wa * data[p]
          g += wa * data[p + 1]
          b += wa * data[p + 2]
          a += wa
        }
        const q = y * stride + x * 4
        tmp[q] = r
        tmp[q + 1] = g
        tmp[q + 2] = b
        tmp[q + 3] = a
      }
    }

    // 세로 방향
    const piece = new ImageData(nw, count)
    const acc = new Float32Array(stride)
    for (let y = 0; y < count; y++) {
      const { start, weights } = rows[top + y]
      acc.fill(0)
      for (let k = 0; k < weights.length; k++) {
        const v = weights[k]
        const line = (start - y0 + k) * stride
        for (let i = 0; i < stride; i++) acc[i] += v * tmp[line + i]
      }
      const line = y * stride
      for (let i = 0; i < stride; i += 4) {
        const a = acc[i + 3]
        if (a <= 0) continue
        piece.data[line + i] = acc[i] / a
        piece.data[line + i + 1] = acc[i + 1] / a
        piece.data[line + i + 2] = acc[i + 2] / a
        piece.data[line + i + 3] = a
      }
    }
    to.putImageData(piece, 0, top)
  }
  return out
}
