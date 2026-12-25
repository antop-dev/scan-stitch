import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type Ref,
} from 'react'
import { ClipboardCopy, Crop, Maximize2, Minimize2, Save, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/icon-button'
import { MAX_CANVAS_PIXELS, resampled } from '@/lib/images'
import { cn } from '@/lib/utils'
import type { CropRect, StatusKind } from '@/types'

export interface ResultHandle {
  show(img: { width: number; height: number; data: { buffer: ArrayBuffer } }, baseInfo: string): void
  clear(): void
  applyCrop(): void
  resetCrop(): void
  setCrop(r: CropRect | null): void
  getState(): {
    hasResult: boolean
    cropping: boolean
    crop: CropRect | null
    width: number
    height: number
    canReset: boolean
  }
}

interface Props {
  busy: boolean
  onStatus: (text: string, kind?: StatusKind) => void
  ref?: Ref<ResultHandle>
}

type Mode = 'new' | 'move' | 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se'

interface Drag {
  mode: Mode
  sx: number
  sy: number
  px: number
  py: number
  orig: CropRect | null
  /** 이미지 가장자리를 끌어 줄이는 그림판식 자르기 (놓으면 바로 자름) */
  edge?: boolean
}

const MIN_CROP = 1
const HIT_PX = 9 // 화면 기준 모서리·변 판정 범위
const CURSORS: Record<Mode, string> = {
  new: 'crosshair', move: 'move', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize',
  nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize',
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

export function ResultPanel({ busy, onStatus, ref }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  const layerRef = useRef<HTMLDivElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)

  const [hasResult, setHasResult] = useState(false)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [edited, setEdited] = useState(false)
  const [baseInfo, setBaseInfo] = useState('')
  /** null = 화면에 맞춤, 숫자 = 고정 배율 (1 = 원본 크기) */
  const [zoom, setZoom] = useState<number | null>(null)
  const anchorRef = useRef<{ ix: number; iy: number; mx: number; my: number } | null>(null)
  const [viewPct, setViewPct] = useState<number | null>(null)
  const [hasSel, setHasSel] = useState(false)

  const hasResultRef = useRef(false)
  const cropRef = useRef<CropRect | null>(null)
  const dragRef = useRef<Drag | null>(null)
  /** 자르기/크기 조절 전 원본 ("원래대로"용) */
  const uncroppedRef = useRef<HTMLCanvasElement | null>(null)
  const busyRef = useRef(busy)
  busyRef.current = busy
  const onStatusRef = useRef(onStatus)
  onStatusRef.current = onStatus

  /** 캔버스의 화면 위치에 맞춰 덮개와 선택 상자를 배치하고 보기 배율을 갱신 */
  const layoutCrop = useCallback(() => {
    const canvas = canvasRef.current
    const preview = previewRef.current
    const layerEl = layerRef.current
    const boxEl = boxRef.current
    if (!canvas || !preview || !layerEl || !boxEl) return
    if (!hasResultRef.current || canvas.hidden || !canvas.width) {
      setViewPct(null)
      layerEl.hidden = true
      boxEl.hidden = true
      return
    }
    const cr = canvas.getBoundingClientRect()
    const pr = preview.getBoundingClientRect()
    setViewPct(Math.round((cr.width / canvas.width) * 100))
    layerEl.hidden = false
    const layer = layerEl.style
    layer.left = cr.left - pr.left + preview.scrollLeft - preview.clientLeft + 'px'
    layer.top = cr.top - pr.top + preview.scrollTop - preview.clientTop + 'px'
    layer.width = cr.width + 'px'
    layer.height = cr.height + 'px'
    const crop = cropRef.current
    if (!crop) {
      boxEl.hidden = true
      return
    }
    const kx = cr.width / canvas.width
    const ky = cr.height / canvas.height
    boxEl.hidden = false
    const b = boxEl.style
    b.left = crop.x * kx + 'px'
    b.top = crop.y * ky + 'px'
    b.width = crop.w * kx + 'px'
    b.height = crop.h * ky + 'px'
  }, [])

  const updateCrop = useCallback(
    (next: CropRect | null) => {
      cropRef.current = next
      setHasSel(!!next)
      layoutCrop()
    },
    [layoutCrop]
  )

  useLayoutEffect(() => {
    // 휠 확대/축소: 커서 아래의 이미지 지점이 제자리에 머물도록 스크롤 보정
    const a = anchorRef.current
    const canvas = canvasRef.current
    const preview = previewRef.current
    if (a && canvas && preview && canvas.width) {
      anchorRef.current = null
      const cr = canvas.getBoundingClientRect()
      const pr = preview.getBoundingClientRect()
      const curX = cr.left + (a.ix * cr.width) / canvas.width
      const curY = cr.top + (a.iy * cr.height) / canvas.height
      preview.scrollLeft += curX - (pr.left + preview.clientLeft + a.mx)
      preview.scrollTop += curY - (pr.top + preview.clientTop + a.my)
    }
    layoutCrop()
  }, [hasResult, size, zoom, hasSel, layoutCrop])

  /** 자르기/크기 조절 직전 이미지를 한 번만 보관 */
  const keepOriginal = () => {
    const canvas = canvasRef.current!
    if (uncroppedRef.current) return
    const keep = document.createElement('canvas')
    keep.width = canvas.width
    keep.height = canvas.height
    keep.getContext('2d')!.drawImage(canvas, 0, 0)
    uncroppedRef.current = keep
    setEdited(true)
  }

  const show: ResultHandle['show'] = (img, info) => {
    const canvas = canvasRef.current!
    canvas.width = img.width
    canvas.height = img.height
    canvas
      .getContext('2d')!
      .putImageData(new ImageData(new Uint8ClampedArray(img.data.buffer), img.width, img.height), 0, 0)
    uncroppedRef.current = null
    dragRef.current = null
    cropRef.current = null
    hasResultRef.current = true
    setEdited(false)
    setHasSel(false)
    setZoom(null)
    setBaseInfo(info)
    setSize({ w: img.width, h: img.height })
    setHasResult(true)
  }

  const clear: ResultHandle['clear'] = () => {
    hasResultRef.current = false
    uncroppedRef.current = null
    dragRef.current = null
    cropRef.current = null
    if (previewRef.current) previewRef.current.style.cursor = ''
    setEdited(false)
    setHasSel(false)
    setSize({ w: 0, h: 0 })
    setHasResult(false)
  }

  /** 선택 영역으로 바로 자르기 (CROP 버튼) */
  const applyCrop = () => {
    const canvas = canvasRef.current!
    const crop = cropRef.current
    if (!hasResultRef.current || !crop) return
    const { x, y, w, h } = crop
    if (w === canvas.width && h === canvas.height) {
      updateCrop(null)
      onStatusRef.current('전체 영역이 선택되어 자르지 않았습니다.')
      return
    }
    keepOriginal()
    const piece = canvas.getContext('2d')!.getImageData(x, y, w, h)
    canvas.width = w
    canvas.height = h
    canvas.getContext('2d')!.putImageData(piece, 0, 0)
    dragRef.current = null
    setSize({ w, h })
    updateCrop(null)
    onStatusRef.current(`${w} × ${h}px 로 잘랐습니다. ([원래대로]로 되돌릴 수 있습니다)`, 'ok')
  }

  const resetCrop = () => {
    const canvas = canvasRef.current!
    const orig = uncroppedRef.current
    if (!orig || busyRef.current) return
    dragRef.current = null
    canvas.width = orig.width
    canvas.height = orig.height
    canvas.getContext('2d')!.drawImage(orig, 0, 0)
    uncroppedRef.current = null
    setEdited(false)
    setSize({ w: canvas.width, h: canvas.height })
    updateCrop(null)
    onStatusRef.current('자르기 전의 합친 이미지로 되돌렸습니다.')
  }

  /** 실제 픽셀 크기를 바꾼다 (50% / 75% 버튼) */
  const applyResize = (w: number, h: number) => {
    const canvas = canvasRef.current!
    if (!hasResultRef.current || busyRef.current) return
    w = Math.max(1, Math.round(w))
    h = Math.max(1, Math.round(h))
    if (w === canvas.width && h === canvas.height) return
    if (w * h > MAX_CANVAS_PIXELS) {
      onStatusRef.current(`${w} × ${h}px 는 너무 커서 만들 수 없습니다.`, 'error')
      return
    }
    keepOriginal()
    const out = resampled(canvas, w, h)
    canvas.width = w
    canvas.height = h
    canvas.getContext('2d')!.drawImage(out, 0, 0)
    out.width = out.height = 0
    dragRef.current = null
    setSize({ w, h })
    updateCrop(null)
    onStatusRef.current(`${w} × ${h}px 로 크기를 바꿨습니다. ([원래대로]로 되돌릴 수 있습니다)`, 'ok')
  }

  const exportBlob = (type: string, quality?: number) =>
    new Promise<Blob | null>((resolve) => canvasRef.current!.toBlob(resolve, type, quality))

  const saveResult = async () => {
    if (!hasResultRef.current) return
    const filePath = await window.scanApi.chooseSavePath('합친이미지.png')
    if (!filePath) return
    const isJpeg = /\.jpe?g$/i.test(filePath)
    onStatusRef.current('저장하는 중…')
    const blob = await exportBlob(isJpeg ? 'image/jpeg' : 'image/png', 0.95)
    if (!blob) {
      onStatusRef.current('이미지를 인코딩하지 못했습니다.', 'error')
      return
    }
    try {
      await window.scanApi.writeFile(filePath, new Uint8Array(await blob.arrayBuffer()))
      onStatusRef.current(`저장했습니다: ${filePath}`, 'ok')
    } catch (e) {
      onStatusRef.current('저장에 실패했습니다: ' + (e as Error).message, 'error')
    }
  }

  const copyResult = async () => {
    const canvas = canvasRef.current!
    if (!hasResultRef.current) return
    onStatusRef.current('클립보드로 복사하는 중…')
    const blob = await exportBlob('image/png')
    if (!blob) {
      onStatusRef.current('이미지를 인코딩하지 못했습니다.', 'error')
      return
    }
    try {
      await window.scanApi.copyImage(new Uint8Array(await blob.arrayBuffer()))
      onStatusRef.current(`${canvas.width} × ${canvas.height}px 이미지를 클립보드로 복사했습니다.`, 'ok')
    } catch (e) {
      onStatusRef.current('복사에 실패했습니다: ' + (e as Error).message, 'error')
    }
  }

  useImperativeHandle(ref, () => ({
    show,
    clear,
    applyCrop,
    resetCrop,
    setCrop: (r) => updateCrop(r),
    getState: () => ({
      hasResult: hasResultRef.current,
      cropping: hasResultRef.current,
      crop: cropRef.current,
      width: canvasRef.current!.width,
      height: canvasRef.current!.height,
      canReset: !!uncroppedRef.current,
    }),
  }))

  /* -------------------------------------------------------- 마우스 선택 */

  /** 화면 좌표 → 이미지 픽셀 좌표 (소수) */
  const toImage = (e: { clientX: number; clientY: number }) => {
    const canvas = canvasRef.current!
    const r = canvas.getBoundingClientRect()
    return {
      x: ((e.clientX - r.left) * canvas.width) / r.width,
      y: ((e.clientY - r.top) * canvas.height) / r.height,
      scale: canvas.width / r.width,
    }
  }

  const hitTest = (p: { x: number; y: number; scale: number }): Mode => {
    const crop = cropRef.current
    if (!crop) return 'new'
    const tol = HIT_PX * p.scale
    const x1 = crop.x + crop.w
    const y1 = crop.y + crop.h
    const inX = p.x >= crop.x - tol && p.x <= x1 + tol
    const inY = p.y >= crop.y - tol && p.y <= y1 + tol
    if (!inX || !inY) return 'new'
    const l = Math.abs(p.x - crop.x) <= tol
    const r = Math.abs(p.x - x1) <= tol
    const t = Math.abs(p.y - crop.y) <= tol
    const b = Math.abs(p.y - y1) <= tol
    if (t && l) return 'nw'
    if (t && r) return 'ne'
    if (b && l) return 'sw'
    if (b && r) return 'se'
    if (t) return 'n'
    if (b) return 's'
    if (l) return 'w'
    if (r) return 'e'
    return 'move'
  }

  /** 이미지 가장자리(상하좌우·모서리) 근처인지 판정 */
  const edgeHit = (p: { x: number; y: number; scale: number }): Mode | null => {
    const canvas = canvasRef.current!
    const tol = HIT_PX * p.scale
    const W = canvas.width
    const H = canvas.height
    if (p.x < -tol || p.x > W + tol || p.y < -tol || p.y > H + tol) return null
    const l = p.x <= tol
    const r = p.x >= W - tol
    const t = p.y <= tol
    const b = p.y >= H - tol
    const v = (t ? 'n' : '') + (b ? 's' : '')
    const h = (l ? 'w' : '') + (r ? 'e' : '')
    // 너무 작게 보여 양쪽이 겹치면 가장자리 자르기를 하지 않는다
    if ((l && r) || (t && b)) return null
    return ((v + h) || null) as Mode | null
  }

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const canvas = canvasRef.current!
    const preview = previewRef.current!
    if (!hasResultRef.current || e.button !== 0 || canvas.hidden) return
    const pr = preview.getBoundingClientRect()
    // 스크롤바 클릭은 무시
    if (e.clientX - pr.left >= preview.clientWidth || e.clientY - pr.top >= preview.clientHeight) return
    e.preventDefault()
    const p = toImage(e)
    let mode = hitTest(p)
    let edge = false
    let orig = cropRef.current ? { ...cropRef.current } : null
    if (mode === 'new') {
      const eh = edgeHit(p)
      if (eh) {
        mode = eh
        edge = true
        orig = { x: 0, y: 0, w: canvas.width, h: canvas.height }
      }
    }
    dragRef.current = {
      mode,
      edge,
      sx: clamp(Math.round(p.x), 0, canvas.width),
      sy: clamp(Math.round(p.y), 0, canvas.height),
      px: p.x,
      py: p.y,
      orig,
    }
    preview.setPointerCapture(e.pointerId)
  }

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const canvas = canvasRef.current!
    const preview = previewRef.current!
    if (!hasResultRef.current) return
    const p = toImage(e)
    const drag = dragRef.current
    if (!drag) {
      if (canvas.hidden) {
        preview.style.cursor = ''
        return
      }
      const m = hitTest(p)
      preview.style.cursor = CURSORS[m === 'new' ? (edgeHit(p) ?? 'new') : m]
      return
    }
    const W = canvas.width
    const H = canvas.height
    const cx = clamp(Math.round(p.x), 0, W)
    const cy = clamp(Math.round(p.y), 0, H)
    const o = drag.orig
    let crop: CropRect
    if (drag.mode === 'new' || !o) {
      crop = {
        x: Math.min(drag.sx, cx), y: Math.min(drag.sy, cy),
        w: Math.abs(cx - drag.sx), h: Math.abs(cy - drag.sy),
      }
    } else if (drag.mode === 'move') {
      const dx = Math.round(p.x - drag.px)
      const dy = Math.round(p.y - drag.py)
      crop = { x: clamp(o.x + dx, 0, W - o.w), y: clamp(o.y + dy, 0, H - o.h), w: o.w, h: o.h }
    } else {
      let x0 = o.x
      let x1 = o.x + o.w
      let y0 = o.y
      let y1 = o.y + o.h
      const m = drag.mode
      if (m.includes('w')) x0 = cx
      if (m.includes('e')) x1 = cx
      if (m.includes('n')) y0 = cy
      if (m.includes('s')) y1 = cy
      crop = { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) }
    }
    updateCrop(crop)
  }

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag) return
    dragRef.current = null
    const preview = previewRef.current!
    if (preview.hasPointerCapture(e.pointerId)) preview.releasePointerCapture(e.pointerId)
    let crop = cropRef.current
    if (drag.edge) {
      // 그림판처럼: 가장자리를 끌었다 놓으면 바로 자른다
      const c = canvasRef.current!
      if (crop && crop.w >= MIN_CROP && crop.h >= MIN_CROP && (crop.w < c.width || crop.h < c.height)) applyCrop()
      else updateCrop(null)
      return
    }
    // 너무 작은 선택(단순 클릭)은 선택 해제
    if (crop && (crop.w < MIN_CROP || crop.h < MIN_CROP)) crop = null
    if (drag.mode === 'new' && crop && crop.w < 3 && crop.h < 3) crop = null
    updateCrop(crop)
  }

  useEffect(() => {
    const preview = previewRef.current
    const onKey = (e: KeyboardEvent) => {
      if (!hasResultRef.current) return
      // 버튼·체크박스에 포커스가 있을 때의 Enter 는 그 컨트롤이 처리한다
      if ((e.target as HTMLElement | null)?.closest?.('button, input, [role="checkbox"]')) return
      if (e.key === 'Escape') updateCrop(null)
      else if (e.key === 'Enter' && cropRef.current) applyCrop()
    }
    const onWheel = (e: WheelEvent) => {
      const canvas = canvasRef.current
      const preview = previewRef.current
      if (!hasResultRef.current || !canvas || !preview || canvas.hidden || !canvas.width) return
      e.preventDefault()
      const cr = canvas.getBoundingClientRect()
      const pr = preview.getBoundingClientRect()
      const cur = cr.width / canvas.width
      let dy = e.deltaY
      if (e.deltaMode === 1) dy *= 16
      else if (e.deltaMode === 2) dy *= 100
      // 터치패드 확대/축소(pinch)는 ctrlKey 와 함께 작은 deltaY 로 온다
      const next = clamp(cur * Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0015)), 0.02, 16)
      if (Math.abs(next - cur) < 1e-6) return
      anchorRef.current = {
        ix: clamp(((e.clientX - cr.left) * canvas.width) / cr.width, 0, canvas.width),
        iy: clamp(((e.clientY - cr.top) * canvas.height) / cr.height, 0, canvas.height),
        mx: e.clientX - pr.left - preview.clientLeft,
        my: e.clientY - pr.top - preview.clientTop,
      }
      setZoom(next)
    }
    preview?.addEventListener('wheel', onWheel, { passive: false })
    document.addEventListener('keydown', onKey)
    window.addEventListener('resize', layoutCrop)
    const ro = new ResizeObserver(layoutCrop)
    if (previewRef.current) ro.observe(previewRef.current)
    if (canvasRef.current) ro.observe(canvasRef.current)
    return () => {
      preview?.removeEventListener('wheel', onWheel)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', layoutCrop)
      ro.disconnect()
    }
  }, [layoutCrop, updateCrop])

  const zoomLabel = zoom === null ? '원본 크기로 보기' : '화면에 맞춰 보기'

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col rounded-xl border bg-card p-3">
      <div className="mb-2.5 flex items-center gap-2">
        <span id="result-info" className="min-w-0 truncate text-muted-foreground">
          {hasResult
            ? `${edited ? '편집한' : '합친'} 이미지: ${size.w} × ${size.h}px · ${baseInfo}`
            : '결과가 여기에 표시됩니다.'}
        </span>
        <span id="view-info" className="ml-1 font-semibold whitespace-nowrap">
          {hasResult && viewPct !== null ? `보기 배율: ${viewPct}%` : ''}
        </span>
        <span className="flex-1" />
        <IconButton
          id="btn-zoom"
          label={zoomLabel}
          variant="outline"
          disabled={!hasResult}
          onClick={() => setZoom((z) => (z === null ? 1 : null))}
        >
          {zoom === null ? <Maximize2 /> : <Minimize2 />}
        </IconButton>
        <div className="inline-flex" role="group" aria-label="축소">
          {[
            { id: 'btn-25', pct: 25, min: 4, title: '이미지를 1/4(25%) 크기로 줄입니다' },
            { id: 'btn-half', pct: 50, min: 2, title: '이미지를 1/2(50%) 크기로 줄입니다' },
            { id: 'btn-75', pct: 75, min: 2, title: '이미지를 3/4(75%) 크기로 줄입니다' },
          ].map((b, i, arr) => (
            <Button
              key={b.id}
              id={b.id}
              variant="outline"
              size="sm"
              title={b.title}
              className={cn(
                i > 0 && 'rounded-l-none border-l-0',
                i < arr.length - 1 && 'rounded-r-none'
              )}
              disabled={busy || !hasResult || size.w < b.min || size.h < b.min}
              onClick={() => applyResize((size.w * b.pct) / 100, (size.h * b.pct) / 100)}
            >
              {b.pct}%
            </Button>
          ))}
        </div>
        <IconButton
          id="btn-reset"
          label="원래대로"
          variant="outline"
          hidden={!(hasResult && edited)}
          disabled={busy}
          onClick={resetCrop}
        >
          <Undo2 />
        </IconButton>
        <IconButton
          id="btn-crop"
          label="CROP (선택한 영역으로 바로 자르기)"

          disabled={busy || !hasResult || !hasSel}
          onClick={applyCrop}
        >
          <Crop />
        </IconButton>
        <IconButton id="btn-copy" label="클립보드로 복사" disabled={busy || !hasResult} onClick={copyResult}>
          <ClipboardCopy />
        </IconButton>
        <IconButton id="btn-save" label="저장…" disabled={busy || !hasResult} onClick={saveResult}>
          <Save />
        </IconButton>
      </div>
      <div
        id="preview"
        ref={previewRef}
        className={cn(
          'preview preview-bg relative flex min-h-0 flex-1 items-start justify-start overflow-auto rounded-lg',
          hasResult && 'cropping'
        )}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onScroll={layoutCrop}
      >
        <canvas
          id="result-canvas"
          ref={canvasRef}
          className={zoom === null ? 'fit' : ''}
          style={zoom !== null ? { width: size.w * zoom, height: size.h * zoom } : undefined}
          hidden={!hasResult}
        />
        <div id="crop-layer" ref={layerRef} className="crop-layer" hidden>
          <div id="crop-box" ref={boxRef} className="crop-box" hidden />
        </div>
        <div
          id="preview-empty"
          className="absolute inset-0 flex items-center justify-center text-muted-foreground"
          hidden={hasResult}
        >
          아직 합친 이미지가 없습니다
        </div>
      </div>
    </section>
  )
}
