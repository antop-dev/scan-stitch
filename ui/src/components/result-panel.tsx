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
import { Baseline, ClipboardCopy, Crop, Maximize2, Minimize2, Save, Undo2 } from 'lucide-react'
import ColorAdjust, { type ColorCurves, type ColorLuts, type ColorMatch } from '../../../src/color-adjust.js'
import { Button } from '@/components/ui/button'
import { COLOR_FILTER_ID, ColorButton } from '@/components/color-button'
import { IconButton } from '@/components/icon-button'
import { MAX_CANVAS_PIXELS, resampled, shrunkPixels } from '@/lib/images'
import { cn } from '@/lib/utils'
import type { CropRect, LogLevel, StatusKind } from '@/types'

export interface ResultHandle {
  /** openedName 을 주면 합친 결과가 아니라 [열기]로 불러온 파일로 표시한다 */
  show(img: { width: number; height: number; data: { buffer: ArrayBufferLike } }, baseInfo: string, openedName?: string): void
  clear(): void
  applyCrop(): void
  resetCrop(): void
  /** onAutoFinish 를 주면 합치기에 이어지는 자동 보정: 끝나면(성공/실패/보정 불필요, 취소 제외) 불러 준다 */
  deskew(onAutoFinish?: () => void): void
  /** 결과가 뚜렷하게 누런지 판단해 로그에 남기고, 누러면 색보정 아이콘을 강조한다 */
  checkCast(): boolean
  /** 진행 중인 수평 보정을 중단한다 (결과 이미지는 그대로) */
  cancelDeskew(): void
  setCrop(r: CropRect | null): void
  getState(): {
    hasResult: boolean
    cropping: boolean
    crop: CropRect | null
    width: number
    height: number
    canReset: boolean
    canUndo: boolean
    canRedo: boolean
  }
}

interface Props {
  busy: boolean
  onStatus: (text: string, kind?: StatusKind) => void
  /** 작업 완료: 상태 표시줄과 토스트로 함께 알린다 */
  onDone: (text: string) => void
  onLog: (level: LogLevel, text: string) => void
  /** 수평 보정이 시작/종료될 때 앱 전체의 작업 중 상태를 바꾼다 */
  onDeskewing: (busy: boolean) => void
  ref?: Ref<ResultHandle>
}

/** deskew-worker.js 가 보내는 메시지. image 가 null 이면 보정할 필요가 없거나 글자를 찾지 못한 것 */
type DeskewMessage =
  | { type: 'progress'; value: number }
  | { type: 'error'; message: string }
  | {
      type: 'done'
      skew: { angle: number; confidence: number; glyphs: number; found: boolean }
      image: { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> } | null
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

/** 편집 이력 한 칸. canvas 는 만든 뒤 고치지 않는다 */
interface Snapshot {
  canvas: HTMLCanvasElement
  edited: boolean
  /** 이 상태와 다음 상태 사이에 한 작업 (안내 문구용) */
  action: string
}

/** 실행 취소/다시 실행용으로 보관하는 픽셀 수 한도 (약 512MB). 넘으면 오래된 것부터 버리되 최소 한 단계는 남긴다 */
const MAX_HISTORY_PIXELS = MAX_CANVAS_PIXELS / 2
const COLOR_ROWS = 512 // 색 보정을 한 번에 적용하는 행 수 (큰 이미지의 메모리 사용량 제한)
const CAST_SAMPLE_DIM = 800 // 누런기를 판단할 때 쓰는 축소본의 긴 변(px)
const MIN_CROP = 1
const HIT_PX = 9 // 화면 기준 모서리·변 판정 범위
const CURSORS: Record<Mode, string> = {
  new: 'crosshair', move: 'move', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize',
  nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize',
}

/** 로그용: R 32→40 80→85 … */
const curveText = (curves: ColorCurves) =>
  (['r', 'g', 'b'] as const)
    .map((c) => `${c.toUpperCase()} ${curves[c].map((v, i) => `${ColorAdjust.POINTS[i]}→${v}`).join(' ')}`)
    .join(', ')

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

export function ResultPanel({ busy, onStatus, onDone, onLog, onDeskewing, ref }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  const layerRef = useRef<HTMLDivElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)

  const [hasResult, setHasResult] = useState(false)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [edited, setEdited] = useState(false)
  const [baseInfo, setBaseInfo] = useState('')
  /** [열기]로 불러온 파일 이름. null 이면 합친 결과 */
  const [openedName, setOpenedName] = useState<string | null>(null)
  const openedNameRef = useRef<string | null>(null)
  /** null = 화면에 맞춤, 숫자 = 고정 배율 (1 = 원본 크기) */
  const [zoom, setZoom] = useState<number | null>(null)
  const anchorRef = useRef<{ ix: number; iy: number; mx: number; my: number } | null>(null)
  const [viewPct, setViewPct] = useState<number | null>(null)
  const [hasSel, setHasSel] = useState(false)
  const [colorOpen, setColorOpen] = useState(false)
  const [yellowCast, setYellowCast] = useState(false)
  /** 새 결과가 나올 때마다 올려 색 보정 창을 처음 상태로 되돌린다 */
  const [resultId, setResultId] = useState(0)

  const hasResultRef = useRef(false)
  const cropRef = useRef<CropRect | null>(null)
  const dragRef = useRef<Drag | null>(null)
  const deskewWorkerRef = useRef<Worker | null>(null)
  const deskewTimerRef = useRef(0)
  const editedRef = useRef(false)
  const savingRef = useRef(false)
  const undoRef = useRef<Snapshot[]>([])
  const redoRef = useRef<Snapshot[]>([])
  /** 편집 전 원본 ("원래대로"용). 처음 편집할 때 만들고, 이력의 편집 전 상태도 이것을 함께 쓴다 */
  const uncroppedRef = useRef<HTMLCanvasElement | null>(null)
  const busyRef = useRef(busy)
  busyRef.current = busy
  const onStatusRef = useRef(onStatus)
  onStatusRef.current = onStatus
  const onDoneRef = useRef(onDone)
  onDoneRef.current = onDone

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

  const markEdited = (v: boolean) => {
    editedRef.current = v
    setEdited(v)
  }

  /** 지금 이미지를 이력에 넣을 형태로 보관한다 */
  const snapshot = (action: string): Snapshot => {
    const canvas = canvasRef.current!
    const wasEdited = editedRef.current
    if (!wasEdited && uncroppedRef.current) return { canvas: uncroppedRef.current, edited: false, action }
    const keep = document.createElement('canvas')
    keep.width = canvas.width
    keep.height = canvas.height
    keep.getContext('2d')!.drawImage(canvas, 0, 0)
    if (!wasEdited) uncroppedRef.current = keep
    return { canvas: keep, edited: wasEdited, action }
  }

  /** 버리는 이력의 픽셀 메모리를 바로 돌려준다 (원본은 "원래대로"가 계속 쓴다) */
  const release = (s: Snapshot) => {
    if (s.canvas !== uncroppedRef.current) s.canvas.width = s.canvas.height = 0
  }

  const trimHistory = () => {
    const undo = undoRef.current
    const redo = redoRef.current
    const cost = (s: Snapshot) => (s.canvas === uncroppedRef.current ? 0 : s.canvas.width * s.canvas.height)
    let total = [...undo, ...redo].reduce((sum, s) => sum + cost(s), 0)
    // 두 배열 모두 앞쪽이 지금 상태에서 가장 먼 이력이다
    for (const list of [undo, redo]) {
      while (total > MAX_HISTORY_PIXELS && list.length > 1) {
        const old = list.shift()!
        total -= cost(old)
        release(old)
      }
    }
  }

  const clearHistory = () => {
    uncroppedRef.current = null
    for (const s of [...undoRef.current, ...redoRef.current]) release(s)
    undoRef.current = []
    redoRef.current = []
  }

  /** 이미지를 바꾸기 직전에 부른다: 지금 상태를 실행 취소 이력에 넣고 다시 실행 이력은 비운다 */
  const beginEdit = (action: string) => {
    undoRef.current.push(snapshot(action))
    redoRef.current.forEach(release)
    redoRef.current = []
    trimHistory()
    markEdited(true)
  }

  const drawImage = (src: HTMLCanvasElement) => {
    const canvas = canvasRef.current!
    canvas.width = src.width
    canvas.height = src.height
    canvas.getContext('2d')!.drawImage(src, 0, 0)
    dragRef.current = null
    setSize({ w: src.width, h: src.height })
    updateCrop(null)
  }

  /** 실행 취소(Ctrl+Z) / 다시 실행(Ctrl+Y) */
  const stepHistory = (dir: 'undo' | 'redo') => {
    // 처리 중이거나 마우스로 영역을 끌고 있을 때는 이미지를 바꾸지 않는다
    if (!hasResultRef.current || busyRef.current || dragRef.current) return
    const [from, to] = dir === 'undo' ? [undoRef.current, redoRef.current] : [redoRef.current, undoRef.current]
    const name = dir === 'undo' ? '실행 취소' : '다시 실행'
    const target = from.pop()
    if (!target) {
      onStatusRef.current(`${name}할 편집이 없습니다.`)
      return
    }
    to.push(snapshot(target.action))
    drawImage(target.canvas)
    markEdited(target.edited)
    release(target)
    trimHistory()
    const { width, height } = canvasRef.current!
    onDoneRef.current(`${name}: ${target.action} (${width} × ${height}px)`)
  }

  const show: ResultHandle['show'] = (img, info, opened) => {
    const canvas = canvasRef.current!
    canvas.width = img.width
    canvas.height = img.height
    canvas
      .getContext('2d')!
      .putImageData(new ImageData(new Uint8ClampedArray(img.data.buffer as ArrayBuffer), img.width, img.height), 0, 0)
    clearHistory()
    setYellowCast(false)
    setColorOpen(false)
    setResultId((v) => v + 1)
    dragRef.current = null
    cropRef.current = null
    hasResultRef.current = true
    markEdited(false)
    setHasSel(false)
    setZoom(null)
    setBaseInfo(info)
    openedNameRef.current = opened ?? null
    setOpenedName(openedNameRef.current)
    setSize({ w: img.width, h: img.height })
    setHasResult(true)
  }

  const clear: ResultHandle['clear'] = () => {
    hasResultRef.current = false
    clearHistory()
    dragRef.current = null
    cropRef.current = null
    if (previewRef.current) previewRef.current.style.cursor = ''
    markEdited(false)
    setHasSel(false)
    setSize({ w: 0, h: 0 })
    setHasResult(false)
  }

  /** 선택 영역으로 바로 자르기 (CROP 버튼) */
  const applyCrop = () => {
    const canvas = canvasRef.current!
    const crop = cropRef.current
    if (!hasResultRef.current || !crop || busyRef.current) return
    const { x, y, w, h } = crop
    if (w === canvas.width && h === canvas.height) {
      updateCrop(null)
      onStatusRef.current('전체 영역이 선택되어 자르지 않았습니다.')
      return
    }
    beginEdit('자르기')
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
    const orig = uncroppedRef.current
    if (!orig || !editedRef.current || busyRef.current) return
    beginEdit('원래대로')
    drawImage(orig)
    markEdited(false)
    onDoneRef.current(`편집하기 전의 ${openedNameRef.current === null ? '합친 ' : ''}이미지로 되돌렸습니다.`)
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
    beginEdit('크기 조절')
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

  const logMatch = (name: string, { curves, aligned, score, before, after }: ColorMatch) =>
    onLog(
      aligned ? 'info' : 'warn',
      `[색 보정] 기준 이미지 "${name}" ${aligned ? '위치 맞춤' : '같은 그림이 아니어서 색 분포만 맞춤'} (상관 ${score.toFixed(2)}), ` +
        `평균 색 차이 ${before.toFixed(1)} → ${after.toFixed(1)}, ${curveText(curves)}`
    )

  /** 색 보정 창의 [적용]: 미리보기와 같은 변환표로 실제 픽셀을 바꾼다 */
  const applyColor = (luts: ColorLuts, curves: ColorCurves) => {
    const canvas = canvasRef.current!
    if (!hasResultRef.current || busyRef.current) return
    beginEdit('색 보정')
    const ctx = canvas.getContext('2d')!
    for (let y = 0; y < canvas.height; y += COLOR_ROWS) {
      const piece = ctx.getImageData(0, y, canvas.width, Math.min(COLOR_ROWS, canvas.height - y))
      ColorAdjust.applyLuts(piece.data, luts)
      ctx.putImageData(piece, 0, y)
    }
    setYellowCast(false)
    onLog('info', `[색 보정] ${curveText(curves)}`)
    onStatusRef.current('색을 보정했습니다. ([원래대로]로 되돌릴 수 있습니다)', 'ok')
  }

  const checkCast = () => {
    const canvas = canvasRef.current!
    if (!hasResultRef.current) return false
    const cast = ColorAdjust.estimateCast(shrunkPixels(canvas, CAST_SAMPLE_DIM).data)
    onLog(
      cast.yellow ? 'warn' : 'info',
      `[누런기] 회색 계열 ${(cast.share * 100).toFixed(1)}%, 파랑 치우침 ${cast.shift.toFixed(1)} → ` +
        (cast.yellow ? '누런기 의심' : '뚜렷한 누런기 없음')
    )
    setYellowCast(cast.yellow)
    return cast.yellow
  }

  const cancelDeskew = () => {
    clearTimeout(deskewTimerRef.current)
    deskewWorkerRef.current?.terminate()
    deskewWorkerRef.current = null
  }

  /** 결과 이미지의 글줄 기울기를 찾아 수평이 되도록 돌린다 (수평보정 버튼, 합친 후 자동 수평보정) */
  const deskew = (onAutoFinish?: () => void) => {
    const canvas = canvasRef.current!
    // 자동 보정은 합치기가 막 끝나 busy 가 아직 화면에 반영되지 않은 시점에 불린다
    if (!hasResultRef.current || (busyRef.current && !onAutoFinish)) return
    const finish = (text: string, kind?: StatusKind) => {
      cancelDeskew()
      onDeskewing(false)
      if (kind === 'ok') onDoneRef.current(text)
      else onStatusRef.current(text, kind)
      onAutoFinish?.()
    }
    const fail = (message: string) => {
      onLog('error', `[수평 보정] 실패: ${message}`)
      finish('수평 보정에 실패했습니다: ' + message, 'error')
    }
    busyRef.current = true
    onDeskewing(true)
    onStatusRef.current('글자를 기준으로 기울기를 찾는 중…')
    // 큰 이미지는 픽셀을 읽는 동안 화면이 멈추므로, 작업 중 표시가 먼저 그려진 뒤에 시작한다
    deskewTimerRef.current = window.setTimeout(startWorker, 60)

    function startWorker() {
      try {
        const { width, height, data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
        const worker = new Worker('../src/deskew-worker.js')
        deskewWorkerRef.current = worker
        worker.onerror = (e) => fail(e.message || '알 수 없는 오류')
        worker.onmessage = (e: MessageEvent<DeskewMessage>) => {
          const msg = e.data
          if (msg.type === 'progress') {
            onStatusRef.current(`수평으로 돌리는 중… ${Math.round(msg.value * 100)}%`)
            return
          }
          if (msg.type === 'error') {
            fail(msg.message)
            return
          }
          const { skew, image } = msg
          onLog(
            skew.found ? 'info' : 'warn',
            `[수평 보정] 글자 덩어리 ${skew.glyphs}개, 기울기 ${skew.angle.toFixed(2)}°, 신뢰도 ${skew.confidence.toFixed(2)} → ` +
              (image ? '보정함' : skew.found ? '이미 수평' : '글줄을 찾지 못해 보정하지 않음')
          )
          if (!image) {
            if (skew.found) finish('글자가 이미 수평이라 보정하지 않았습니다.', 'ok')
            else finish('기울기를 판단할 만한 글자를 찾지 못해 보정하지 않았습니다.', onAutoFinish ? undefined : 'error')
            return
          }
          try {
            beginEdit('수평 보정')
            canvas.width = image.width
            canvas.height = image.height
            canvas.getContext('2d')!.putImageData(new ImageData(image.data, image.width, image.height), 0, 0)
          } catch (err) {
            fail((err as Error).message)
            return
          }
          dragRef.current = null
          setSize({ w: image.width, h: image.height })
          updateCrop(null)
          const dir = skew.angle > 0 ? '반시계' : '시계'
          finish(`${dir} 방향으로 ${Math.abs(skew.angle).toFixed(2)}° 돌려 수평을 맞췄습니다. ([원래대로]로 되돌릴 수 있습니다)`, 'ok')
        }
        worker.postMessage({ image: { width, height, data }, maxPixels: MAX_CANVAS_PIXELS }, [data.buffer])
      } catch (err) {
        fail((err as Error).message)
      }
    }
  }

  const exportBlob = (type: string, quality?: number) =>
    new Promise<Blob | null>((resolve) => canvasRef.current!.toBlob(resolve, type, quality))

  const saveResult = async () => {
    // 저장 대화상자가 떠 있거나 저장 중일 때 단축키로 겹쳐 실행되지 않게 한다
    if (!hasResultRef.current || busyRef.current || savingRef.current) return
    savingRef.current = true
    try {
      await saveToFile()
    } catch (e) {
      onStatusRef.current('저장에 실패했습니다: ' + (e as Error).message, 'error')
    } finally {
      savingRef.current = false
    }
  }

  const saveToFile = async () => {
    const filePath = await window.scanApi.chooseSavePath(
      // 원본 파일을 실수로 덮어쓰지 않게 다른 이름을 제안한다
      openedNameRef.current === null ? '합친이미지.png' : `${openedNameRef.current.replace(/\.[^.]+$/, '')}_편집.png`
    )
    if (!filePath) return
    const isJpeg = /\.jpe?g$/i.test(filePath)
    onStatusRef.current('저장하는 중…')
    const blob = await exportBlob(isJpeg ? 'image/jpeg' : 'image/png', 0.95)
    if (!blob) {
      onStatusRef.current('이미지를 인코딩하지 못했습니다.', 'error')
      return
    }
    await window.scanApi.writeFile(filePath, new Uint8Array(await blob.arrayBuffer()))
    onDoneRef.current(`저장했습니다: ${filePath}`)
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
      onDoneRef.current(`${canvas.width} × ${canvas.height}px 이미지를 클립보드로 복사했습니다.`)
    } catch (e) {
      onStatusRef.current('복사에 실패했습니다: ' + (e as Error).message, 'error')
    }
  }

  useImperativeHandle(ref, () => ({
    show,
    clear,
    applyCrop,
    resetCrop,
    deskew,
    checkCast,
    cancelDeskew,
    setCrop: (r) => updateCrop(r),
    getState: () => ({
      hasResult: hasResultRef.current,
      cropping: hasResultRef.current,
      crop: cropRef.current,
      width: canvasRef.current!.width,
      height: canvasRef.current!.height,
      canReset: editedRef.current,
      canUndo: undoRef.current.length > 0,
      canRedo: redoRef.current.length > 0,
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
    if (!hasResultRef.current || busyRef.current || e.button !== 0 || canvas.hidden) return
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
      // 한글 입력 상태에서도 되도록 글자(key)가 아닌 자판 위치(code)로 판정한다. 버튼에 포커스가 있어도 동작한다
      if (e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && (e.code === 'KeyZ' || e.code === 'KeyY' || e.code === 'KeyS')) {
        if (document.querySelector('[role="dialog"], #image-viewer')) return // 설정 창이나 크게 보기가 떠 있을 때는 뒤쪽 이미지를 건드리지 않는다
        e.preventDefault()
        if (e.code === 'KeyS') {
          if (!e.repeat && !dragRef.current) void saveResult()
          return
        }
        stepHistory(e.code === 'KeyZ' ? 'undo' : 'redo')
        return
      }
      // 버튼·체크박스에 포커스가 있을 때의 Enter 는 그 컨트롤이 처리한다
      if ((e.target as HTMLElement | null)?.closest?.('button, input, [role="checkbox"], [role="dialog"]')) return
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

  const colorPreview = colorOpen && hasResult && !busy
  const zoomLabel = zoom === null ? '원본 크기로 보기' : '화면에 맞춰 보기'

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col rounded-xl border bg-card p-3">
      <div className="mb-2.5 flex items-center gap-2">
        <span id="result-info" className="min-w-0 truncate text-muted-foreground">
          {hasResult
            ? `${edited ? '편집한' : openedName === null ? '합친' : '불러온'} 이미지: ${size.w} × ${size.h}px · ${baseInfo}`
            : '결과가 여기에 표시됩니다.'}
        </span>
        <span id="view-info" className="ml-1 font-semibold whitespace-nowrap">
          {hasResult && viewPct !== null ? `보기 배율: ${viewPct}%` : ''}
        </span>
        <span className="flex-1" />
        <IconButton
          id="btn-deskew"
          label="수평보정 (글자를 기준으로 기울기를 찾아 수평으로 맞춥니다)"
          variant="outline"
          disabled={busy || !hasResult}
          onClick={() => deskew()}
        >
          <Baseline />
        </IconButton>
        <ColorButton
          key={resultId}
          highlight={yellowCast}
          disabled={busy || !hasResult}
          open={colorPreview}
          onOpenChange={setColorOpen}
          getPixels={(maxDim) => shrunkPixels(canvasRef.current!, maxDim)}
          onMatched={logMatch}
          onApply={applyColor}
        />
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
        <Button id="btn-save" size="sm" title="결과 이미지를 파일로 저장합니다 (Ctrl+S)" disabled={busy || !hasResult} onClick={saveResult}>
          <Save />
          저장
        </Button>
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
          style={{
            ...(zoom !== null && { width: size.w * zoom, height: size.h * zoom }),
            ...(colorPreview && { filter: `url(#${COLOR_FILTER_ID})` }),
          }}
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
          이미지를 합치거나 오른쪽 위 [열기]로 편집할 파일을 불러오세요
        </div>
      </div>
    </section>
  )
}
