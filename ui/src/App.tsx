import { useEffect, useRef, useState } from 'react'
import { FolderOpen, Layers, RotateCcw, Trash2, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import { Separator } from '@/components/ui/separator'
import { TooltipProvider } from '@/components/ui/tooltip'
import { BusyOverlay } from '@/components/busy-overlay'
import { Toaster, type Toast } from '@/components/toaster'
import { FileList } from '@/components/file-list'
import { LogConsole, logToText } from '@/components/log-console'
import { IconButton } from '@/components/icon-button'
import { SplitHandle, splitColumns, DEFAULT_LEFT_PCT } from '@/components/split-handle'
import { SettingsButton } from '@/components/settings-button'
import { ScanButton, type ScanSettings } from '@/components/scan-button'
import { ResultPanel, type ResultHandle } from '@/components/result-panel'
import { IMAGE_NAME, MAX_CANVAS_PIXELS, encodeItem, formatSize, guessMime, loadImageData } from '@/lib/images'
import { loadSettings, saveSettings, type AppSettings } from '@/lib/settings'
import { playDone } from '@/lib/sound'
import { cn } from '@/lib/utils'
import type { Item, LogLevel, LogLine, StatusKind } from '@/types'

const MAX_LOG_LINES = 5000
const MAX_TOASTS = 1 // 여러 개를 쌓으면 결과 툴바의 버튼을 가리므로 최신 것만 보여준다
const TOAST_MS = 3500

/** 일치도 기준: 이 값 이상으로 닮은 이미지 쌍만 "같은 곳을 겹쳐 찍은 것"으로 본다 (합성 모듈 기본값과 같게 유지) */
const DEFAULT_MIN_SCORE = 0.5
const MIN_SCORE_RANGE = { min: 0.3, max: 0.9, step: 0.05 }
const MIN_SCORE_KEY = 'scan-stitch.minScore'

function loadMinScore() {
  try {
    const v = Number(localStorage.getItem(MIN_SCORE_KEY))
    if (Number.isFinite(v) && v >= MIN_SCORE_RANGE.min && v <= MIN_SCORE_RANGE.max) return v
  } catch {
    /* 저장소를 못 쓰는 환경이면 기본값 */
  }
  return DEFAULT_MIN_SCORE
}

interface DoneMessage {
  type: 'done'
  width: number
  height: number
  data: { buffer: ArrayBuffer }
  placements: { index: number }[]
  unmatched: number[]
}

export default function App() {
  const [items, setItemsState] = useState<Item[]>([])
  const [busy, setBusyState] = useState(false)
  const [minScore, setMinScoreState] = useState(loadMinScore)
  const [appSettings, setAppSettingsState] = useState(loadSettings)
  const [progress, setProgress] = useState<{ value: number; text: string } | null>(null)
  const [status, setStatusState] = useState<{ text: string; kind?: StatusKind }>({ text: '' })
  const [deskewing, setDeskewing] = useState(false)
  const [toasts, setToasts] = useState<Toast[]>([])
  const nextToastId = useRef(1)
  const [scanning, setScanning] = useState(false)
  /** 스캔 진행률(0~100). null = 아직 모름(준비 중이거나 진행률을 알려주지 않는 스캐너) */
  const [scanPct, setScanPct] = useState<number | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [memory, setMemory] = useState<number | null>(null)
  const scanCount = useRef(0)
  const [logs, setLogs] = useState<LogLine[]>([])
  const [logOpen, setLogOpen] = useState(false)
  const nextLogId = useRef(1)
  /** 왼쪽(스캔/업로드) 영역의 너비 비율(%) */
  const [leftPct, setLeftPct] = useState(DEFAULT_LEFT_PCT)

  const itemsRef = useRef<Item[]>([])
  const busyRef = useRef(false)
  const minScoreRef = useRef(minScore)
  minScoreRef.current = minScore
  const setMinScore = (v: number) => {
    const r = Math.round(v * 100) / 100
    setMinScoreState(r)
    try {
      localStorage.setItem(MIN_SCORE_KEY, String(r))
    } catch {
      /* 저장 실패는 무시 */
    }
  }
  /** 스캔/합치기가 끝나는 시점의 설정을 읽기 위한 ref (작업 도중에 바꿔도 반영된다) */
  const appSettingsRef = useRef(appSettings)
  appSettingsRef.current = appSettings
  const setAppSettings = (s: AppSettings) => {
    setAppSettingsState(s)
    saveSettings(s)
  }
  const nextId = useRef(1)
  /** [열기] 실행 번호. 취소하면 올려서 늦게 끝난 불러오기를 버린다 */
  const openRun = useRef(0)
  const workerRef = useRef<Worker | null>(null)
  const resultRef = useRef<ResultHandle>(null)

  const setItems = (fn: (prev: Item[]) => Item[]) => {
    itemsRef.current = fn(itemsRef.current)
    setItemsState(itemsRef.current)
  }
  const setBusy = (v: boolean) => {
    busyRef.current = v
    setBusyState(v)
  }
  /** 오른쪽 위 토스트. 잠시 뒤 스스로 사라진다 */
  const toast = (text: string) => {
    const id = nextToastId.current++
    setToasts((prev) => [...prev, { id, text }].slice(-MAX_TOASTS))
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), TOAST_MS)
  }
  /** 하단 상태 표시줄 */
  const setStatus = (text: string, kind?: StatusKind) => setStatusState({ text, kind })
  /** 작업 완료를 상태 표시줄과 토스트로 함께 알린다 */
  const notifyDone = (text: string) => {
    setStatus(text, 'ok')
    toast(text)
  }

  /* ------------------------------------------------------------------ 로그 */

  const logsRef = useRef<LogLine[]>([])
  function appendLog(level: LogLevel, text: string) {
    const line: LogLine = { id: nextLogId.current++, time: Date.now(), level, text }
    const next = [...logsRef.current, line]
    logsRef.current = next.length > MAX_LOG_LINES ? next.slice(next.length - MAX_LOG_LINES) : next
    setLogs(logsRef.current)
  }
  function clearLogs() {
    logsRef.current = []
    setLogs([])
  }
  async function copyLogs() {
    try {
      await window.scanApi.copyText(logToText(logsRef.current))
      setStatus(`로그 ${logsRef.current.length}줄을 클립보드로 복사했습니다.`, 'ok')
    } catch (e) {
      setStatus('로그 복사에 실패했습니다: ' + (e as Error).message, 'error')
    }
  }
  async function saveLogs() {
    try {
      const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')
      const p = await window.scanApi.saveText(`로그_${stamp}.txt`, logToText(logsRef.current))
      if (p) setStatus(`로그를 저장했습니다: ${p}`, 'ok')
    } catch (e) {
      setStatus('로그 저장에 실패했습니다: ' + (e as Error).message, 'error')
    }
  }

  /* ------------------------------------------------------------ 파일 추가 */

  async function addBlobs(entries: { name: string; blob: Blob }[], source: Item['source'] = 'file') {
    const added: Item[] = []
    for (const { name, blob } of entries) {
      if (!IMAGE_NAME.test(name) && !(blob.type || '').startsWith('image/')) continue
      const item: Item = {
        id: nextId.current++, name, blob, url: URL.createObjectURL(blob),
        width: 0, height: 0, rotation: 0, source, note: '', noteClass: '',
      }
      try {
        const bmp = await createImageBitmap(blob)
        item.width = bmp.width
        item.height = bmp.height
        bmp.close()
      } catch {
        URL.revokeObjectURL(item.url)
        setStatus(`"${name}" 파일을 이미지로 읽을 수 없어 건너뛰었습니다.`, 'error')
        continue
      }
      added.push(item)
      setItems((prev) => [...prev, item])
    }
    if (added.length) setStatus(`${added.length}장을 추가했습니다. (총 ${itemsRef.current.length}장)`)
  }

  async function addFiles(fileList: FileList | File[]) {
    await addBlobs(Array.from(fileList).map((f) => ({ name: f.name, blob: f as Blob })))
  }

  async function runScan(settings: ScanSettings) {
    if (scanning || busyRef.current) return
    setScanning(true)
    setScanPct(null)
    setStatus('스캔 중입니다… 스캐너가 동작을 마칠 때까지 기다려 주세요.')
    const started = Date.now()
    let firstData = 0
    let lastData = 0
    const stopProgress = window.scanApi.onScanProgress((percent) => {
      lastData = Date.now()
      firstData ||= lastData
      setScanPct(percent)
    })
    appendLog(
      'info',
      `===== 스캔 시작 (${new Date().toLocaleString()}) ===== 장치=${settings.deviceId}, ${settings.dpi}DPI, 밝기=${settings.brightness}`
    )
    try {
      const bytes = await window.scanApi.scanImage(settings)
      if (firstData) {
        const sec = (t: number) => ((t - started) / 1000).toFixed(1)
        appendLog('detail', `[스캔 진행] 첫 데이터 ${sec(firstData)}초, 마지막 데이터 ${sec(lastData)}초`)
      }
      scanCount.current += 1
      const name = `스캔 ${scanCount.current}`
      const before = itemsRef.current.length
      await addBlobs([{ name, blob: new Blob([bytes as BlobPart], { type: 'image/png' }) }], 'scan')
      if (itemsRef.current.length > before) {
        if (appSettingsRef.current.scanSound) void playDone()
        toast(`스캔을 완료했습니다: ${name}`)
        const it = itemsRef.current[itemsRef.current.length - 1]
        appendLog('ok', `[스캔 완료] ${name} ${it.width}×${it.height}px, ${formatSize(bytes.length)}, ${((Date.now() - started) / 1000).toFixed(1)}초`)
      } else {
        appendLog('error', `[스캔 실패] 스캔 데이터(${formatSize(bytes.length)})를 이미지로 읽을 수 없습니다.`)
        setLogOpen(true)
      }
    } catch (e) {
      // Electron 이 붙이는 "Error invoking remote method ..." 접두어를 떼고, 상세 내용은 로그에 전부 남긴다
      const full = (e as Error).message.replace(/^Error invoking remote method '[^']*': (Error: )?/, '')
      if (/^스캔을 취소했습니다/.test(full)) {
        appendLog('warn', '[스캔 취소] 사용자가 스캔을 취소했습니다')
        setStatus('스캔을 취소했습니다.')
        return
      }
      const parts = full.split('\n')
      appendLog('error', '[스캔 실패] ' + parts[0])
      for (const line of parts.slice(1)) if (line.trim()) appendLog('detail', line)
      appendLog('detail', `경과 시간 ${((Date.now() - started) / 1000).toFixed(1)}초`)
      setLogOpen(true)
      setStatus('스캔에 실패했습니다. 자세한 내용은 로그를 확인하세요.', 'error')
    } finally {
      stopProgress()
      setScanning(false)
    }
  }

  function cancelScan() {
    void window.scanApi.cancelScan()
  }

  /** 90도씩 돌린다. 원본은 그대로 두고 각도만 기록하며, 합성할 때 적용한다 */
  function rotateItem(id: number, dir: 'left' | 'right') {
    if (busyRef.current) return
    const delta = dir === 'right' ? 90 : 270
    setItems((prev) =>
      prev.map((it) => (it.id === id ? { ...it, rotation: (it.rotation + delta) % 360, note: '', noteClass: '' } : it))
    )
  }

  /** 스캔한 이미지 한 장을 파일로 저장한다 (화면에서 돌린 방향 그대로) */
  async function saveItem(id: number) {
    const item = itemsRef.current.find((it) => it.id === id)
    if (!item) return
    try {
      const filePath = await window.scanApi.chooseSavePath(`${item.name}.png`)
      if (!filePath) return
      setStatus('저장하는 중…')
      const blob = await encodeItem(item, /\.jpe?g$/i.test(filePath) ? 'image/jpeg' : 'image/png')
      await window.scanApi.writeFile(filePath, new Uint8Array(await blob.arrayBuffer()))
      notifyDone(`저장했습니다: ${filePath}`)
    } catch (e) {
      setStatus('저장에 실패했습니다: ' + (e as Error).message, 'error')
    }
  }

  /* -------------------------------------------------------- 파일 추가 */

  async function addFromDialog() {
    try {
      const files = await window.scanApi.openImages()
      await addBlobs(
        files.map((f) => ({ name: f.name, blob: new Blob([f.data as BlobPart], { type: guessMime(f.name) }) }))
      )
    } catch (e) {
      setStatus('파일을 열지 못했습니다: ' + (e as Error).message, 'error')
    }
  }

  /** 상단 [열기]: 이미지 파일 하나를 합치지 않고 결과 영역에 바로 띄워 편집한다 (왼쪽 목록은 그대로) */
  async function openForEdit() {
    if (busyRef.current) return
    let run = 0
    try {
      const [file] = await window.scanApi.openImages(true)
      if (!file || busyRef.current) return
      run = ++openRun.current
      setBusy(true)
      setStatus(`"${file.name}" 파일을 여는 중…`)
      const blob = new Blob([file.data as BlobPart], { type: guessMime(file.name) })
      const bmp = await createImageBitmap(blob).catch(() => {
        throw new Error('이미지로 읽을 수 없는 파일입니다.')
      })
      const { width, height } = bmp
      bmp.close()
      if (width * height > MAX_CANVAS_PIXELS) throw new Error(`이미지(${width} × ${height}px)가 너무 큽니다.`)
      const img = await loadImageData({ blob, rotation: 0 })
      if (run !== openRun.current) return // 여는 도중 취소함
      resultRef.current?.show(img, file.name, file.name)
      setStatus(`"${file.name}" 파일을 열었습니다. (${width} × ${height}px)`, 'ok')
    } catch (e) {
      if (run === openRun.current || !run) setStatus('파일을 열지 못했습니다: ' + (e as Error).message, 'error')
    } finally {
      if (run && run === openRun.current) setBusy(false)
    }
  }

  /** 완전 초기화: 이미지 목록, 합쳐진 이미지, 진행/로그/상태를 모두 비운다 (스캐너 설정은 유지) */
  function resetAll() {
    if (busyRef.current || scanning) return
    itemsRef.current.forEach((it) => URL.revokeObjectURL(it.url))
    scanCount.current = 0
    setItems(() => [])
    resultRef.current?.clear()
    clearLogs()
    setLogOpen(false)
    setProgress(null)
    setStatus('')
  }

  function clearItems() {
    itemsRef.current.forEach((it) => URL.revokeObjectURL(it.url))
    scanCount.current = 0
    setItems(() => [])
    setStatus('')
  }

  /* ------------------------------------------------------------------ 합성 */

  function finishRun() {
    if (workerRef.current) {
      workerRef.current.terminate()
      workerRef.current = null
    }
    setBusy(false)
    setDeskewing(false)
    setProgress(null)
  }

  async function runStitch() {
    if (busyRef.current || itemsRef.current.length < 1) return
    setBusy(true)
    resultRef.current?.clear()
    setItems((prev) => prev.map((it) => ({ ...it, note: '', noteClass: '' })))
    setStatus('')
    setProgress({ value: 0, text: '이미지를 불러오는 중…' })
    clearLogs()
    appendLog('info', `===== 합성 시작 (${new Date().toLocaleString()}) =====`)
    appendLog('info', `[환경] ${navigator.userAgent}`)

    const snapshot = itemsRef.current.slice()
    appendLog('info', `[입력] 이미지 ${snapshot.length}장: ` + snapshot.map((it, i) => `#${i + 1}=${it.name}`).join(', '))
    const images = []
    try {
      for (let i = 0; i < snapshot.length; i++) {
        setProgress({ value: 0.01, text: `이미지를 불러오는 중… (${i + 1}/${snapshot.length})` })
        const img = await loadImageData(snapshot[i])
        images.push({ ...img, name: snapshot[i].name })
      }
    } catch (e) {
      finishRun()
      appendLog('error', '[불러오기 실패] ' + (e as Error).message)
      setLogOpen(true)
      setStatus('이미지를 불러오지 못했습니다: ' + (e as Error).message, 'error')
      return
    }

    const worker = new Worker('../src/worker.js')
    workerRef.current = worker
    worker.onmessage = (e) => {
      const msg = e.data
      if (msg.type === 'progress') setProgress({ value: msg.value, text: msg.message || '' })
      else if (msg.type === 'log') appendLog(msg.level, msg.text)
      else if (msg.type === 'done') onDone(msg, snapshot)
      else if (msg.type === 'error') {
        finishRun()
        appendLog('error', '[오류] ' + msg.message)
        setLogOpen(true)
        setStatus('합성 중 오류가 발생했습니다: ' + msg.message, 'error')
      }
    }
    worker.onerror = (e) => {
      finishRun()
      appendLog('error', '[작업 스레드 오류] ' + (e.message || '알 수 없는 오류'))
      setLogOpen(true)
      setStatus('작업 스레드 오류: ' + (e.message || '알 수 없는 오류'), 'error')
    }
    appendLog('info', `[옵션] 흰 여백 제외=${appSettingsRef.current.removeBg}, 일치도 기준=${minScoreRef.current}`)
    worker.postMessage(
      { images, options: { removeBackground: appSettingsRef.current.removeBg, minScore: minScoreRef.current } },
      images.map((im) => im.data.buffer)
    )
  }

  function onDone(msg: DoneMessage, snapshot: Item[]) {
    if (msg.unmatched.length) setLogOpen(true) // 합치지 못한 이미지가 있으면 원인을 바로 볼 수 있게 펼친다
    if (msg.width * msg.height > MAX_CANVAS_PIXELS) {
      appendLog('error', `[표시 불가] 결과 ${msg.width}×${msg.height}px 가 한계(${MAX_CANVAS_PIXELS}px)를 넘음`)
      setLogOpen(true)
      finishRun()
      setStatus(`결과 이미지(${msg.width}×${msg.height})가 너무 커서 표시/저장할 수 없습니다.`, 'error')
      return
    }
    resultRef.current?.show(msg, `${msg.placements.length}장 사용`)

    const used = new Set(msg.placements.map((p) => snapshot[p.index].id))
    const unmatched = new Set(msg.unmatched.map((i) => snapshot[i].id))
    setItems((prev) =>
      prev.map((it) =>
        used.has(it.id)
          ? { ...it, note: '합성에 사용됨', noteClass: 'ok' }
          : unmatched.has(it.id)
            ? { ...it, note: '겹치는 부분을 찾지 못해 제외됨', noteClass: 'bad' }
            : it
      )
    )

    finishRun()
    // 자동 수평보정을 켰으면 보정까지 끝난 뒤에 완료를 알린다
    const autoDeskew = appSettingsRef.current.autoDeskew
    if (autoDeskew) resultRef.current?.deskew(() => announceDone(msg, snapshot, true))
    else announceDone(msg, snapshot, false)
  }

  /** 합치기 완료를 소리, 토스트, 상태 표시줄로 알린다. 결과가 누렇게 보이면 색보정도 함께 권한다 */
  function announceDone(msg: DoneMessage, snapshot: Item[], deskewed: boolean) {
    if (appSettingsRef.current.stitchSound) void playDone()
    const yellow = resultRef.current?.checkCast() ?? false
    const hint = yellow ? ' 누런기가 있는 것 같습니다. 색보정을 해 보세요.' : ''
    if (msg.unmatched.length) {
      const names = msg.unmatched.map((i) => `"${snapshot[i].name}"`).join(', ')
      setStatus(
        `일부 이미지를 합치지 못했습니다: ${names} — 겹치는 부분이 너무 적거나 방향이 다를 수 있습니다.`,
        'error'
      )
    } else if (snapshot.length === 1) {
      // 자동 수평보정을 했으면 상태 표시줄에는 보정 결과를 남겨 둔다
      if (!deskewed) setStatus('이미지가 1장뿐이라 합성 없이 그대로 표시했습니다.')
      toast('이미지 처리를 완료했습니다.' + hint)
    } else {
      const { width, height } = resultRef.current?.getState() ?? msg // 수평보정을 하면 크기가 달라진다
      toast(`이미지 ${msg.placements.length}장을 합쳤습니다. (${width} × ${height}px)` + hint)
    }
    // 합치지 못한 이미지가 있으면 그 안내를 남겨 둔다 (누런기는 색보정 아이콘 색과 로그로 알 수 있다)
    if (yellow && !msg.unmatched.length) setStatus(hint.trim())
  }

  function cancelRun() {
    if (!busyRef.current) return
    openRun.current++
    resultRef.current?.cancelDeskew()
    finishRun()
    appendLog('warn', '[취소] 사용자가 작업을 취소했습니다')
    setStatus('작업을 취소했습니다.')
  }

  /* ----------------------------------------------------------- 끌어놓기 */

  const addFilesRef = useRef(addFiles)
  addFilesRef.current = addFiles
  useEffect(() => {
    const over = (e: Event) => {
      e.preventDefault()
      if (!busyRef.current) setDragOver(true)
    }
    const leave = (e: DragEvent) => {
      e.preventDefault()
      if (e.target === document.documentElement || !e.relatedTarget) setDragOver(false)
    }
    const drop = (e: DragEvent) => {
      e.preventDefault()
      setDragOver(false)
      if (busyRef.current || !e.dataTransfer) return
      void addFilesRef.current(e.dataTransfer.files)
    }
    document.addEventListener('dragenter', over)
    document.addEventListener('dragover', over)
    document.addEventListener('dragleave', leave)
    document.addEventListener('drop', drop)
    return () => {
      document.removeEventListener('dragenter', over)
      document.removeEventListener('dragover', over)
      document.removeEventListener('dragleave', leave)
      document.removeEventListener('drop', drop)
    }
  }, [])

  // 메모리 사용량 실시간 표시 (2초마다)
  useEffect(() => {
    let alive = true
    const tick = () =>
      window.scanApi.getMemory().then((v) => alive && setMemory(v)).catch(() => {})
    void tick()
    const t = setInterval(tick, 2000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [])

  // 자동화 테스트용 진입점
  useEffect(() => {
    window.scanApp = {
      addFiles,
      runStitch,
      applyCrop: () => resultRef.current?.applyCrop(),
      deskew: () => resultRef.current?.deskew(),
      resetCrop: () => resultRef.current?.resetCrop(),
      setCrop: (r: { x: number; y: number; w: number; h: number } | null) => resultRef.current?.setCrop(r),
      getState: () => ({
        items: itemsRef.current.length,
        busy: busyRef.current,
        ...resultRef.current?.getState(),
      }),
    }
  })

  return (
    <TooltipProvider delayDuration={300}>
      {/* 수평 보정 중에는 뒤쪽 화면을 키보드로도 조작할 수 없게 한다 */}
      <div className="flex h-full flex-col" inert={deskewing}>
        <header className="flex shrink-0 items-start gap-4 border-b px-5 pt-3.5 pb-2.5">
          <div className="min-w-0 flex-1">
            <h1 className="m-0 text-xl font-semibold">스캔 이미지 합치기</h1>
            <p className="mt-1 mb-0 text-muted-foreground">
              구역을 나눠 여러 번 스캔(또는 파일 추가)한 뒤 [이미지 합치기]를 누르면 겹치는 부분을 찾아 하나로 합쳐 줍니다.
            </p>
          </div>
          <Button
            id="btn-open"
            variant="outline"
            size="sm"
            className="-mr-2"
            title="이미지 파일 하나를 불러와 바로 편집합니다"
            disabled={busy}
            onClick={openForEdit}
          >
            <FolderOpen />
            열기
          </Button>
          <SettingsButton settings={appSettings} onChange={setAppSettings} />
        </header>

        <main className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] p-3.5" style={{ gridTemplateColumns: splitColumns(leftPct) }}>
          <section id="input-panel" className="flex min-h-0 min-w-0 flex-col rounded-xl border bg-card p-3">
            <div className="mb-2.5 flex items-center gap-2">
              <ScanButton
                disabled={busy}
                scanning={scanning}
                onScan={runScan}
                onCancel={cancelScan}
                onNotice={setStatus}
              />
              <Button id="btn-add" variant="outline" size="sm" disabled={busy} onClick={addFromDialog}>
                <Upload />
                업로드
              </Button>
              <IconButton
                id="btn-clear"
                label="모두 지우기"
                variant="outline"
                disabled={busy || scanning || items.length === 0}
                onClick={clearItems}
              >
                <Trash2 />
              </IconButton>
              <Button
                id="btn-reset"
                variant="outline"
                size="sm"
                title="이미지 목록, 합쳐진 이미지, 로그를 모두 비웁니다 (스캐너 설정은 유지)"
                disabled={busy || scanning}
                onClick={resetAll}
              >
                <RotateCcw />
                초기화
              </Button>
            </div>

            <div
              id="dropzone"
              className={cn(
                'relative min-h-0 flex-1 overflow-auto rounded-xl border-2 border-dashed p-2 transition-colors',
                dragOver && 'border-primary bg-primary/10'
              )}
            >
              {items.length === 0 && (
                <div
                  id="drop-hint"
                  className="flex h-full min-h-36 flex-col items-center justify-center gap-1.5 p-3 text-center text-muted-foreground"
                >
                  <strong className="font-semibold text-foreground">
                    [스캔]을 누르거나 이미지 파일을 끌어다 놓으세요
                  </strong>
                  <span>구역을 나눠 2장 이상 추가하면 됩니다. 순서는 상관없습니다. (PNG, JPG, BMP, TIFF, WEBP)</span>
                </div>
              )}
              <FileList
                items={items}
                busy={busy}
                onRotate={rotateItem}
                onSave={saveItem}
                onRemove={(id) => {
                  const target = itemsRef.current.find((it) => it.id === id)
                  if (target) URL.revokeObjectURL(target.url)
                  setItems((prev) => prev.filter((it) => it.id !== id))
                }}
              />
            </div>

            <Separator className="mt-3" />

            <div id="opt-score-wrap" className="my-3">
              <div className="flex items-center gap-2">
                <Label htmlFor="opt-score" className="text-[inherit] font-normal">
                  일치도 기준
                </Label>
                <input
                  id="opt-score"
                  type="range"
                  min={MIN_SCORE_RANGE.min}
                  max={MIN_SCORE_RANGE.max}
                  step={MIN_SCORE_RANGE.step}
                  value={minScore}
                  disabled={busy}
                  className="min-w-0 flex-1 accent-primary"
                  onChange={(e) => setMinScore(Number(e.target.value))}
                  onDoubleClick={() => setMinScore(DEFAULT_MIN_SCORE)}
                />
                <span id="opt-score-value" className="w-10 text-right font-semibold tabular-nums">
                  {minScore.toFixed(2)}
                </span>
              </div>
              <p className="mt-1 mb-0 text-xs text-muted-foreground">
                낮출수록 겹침이 적거나 흐린 이미지도 합치지만 엉뚱한 곳에 붙을 위험이 커집니다. 높이면 확실한 것만 합칩니다.
                (더블클릭: 기본값 {DEFAULT_MIN_SCORE.toFixed(2)})
              </p>
            </div>

            <div className="flex gap-2">
              <Button
                id="btn-stitch"
                className="flex-1 font-semibold"
                size="lg"
                disabled={busy || scanning || items.length < 1}
                onClick={runStitch}
              >
                <Layers />
                {items.length === 1 ? '이미지 처리하기' : '이미지 합치기'}
              </Button>
              <Button id="btn-cancel" variant="outline" size="lg" hidden={!busy} onClick={cancelRun}>
                취소
              </Button>
            </div>

            {scanning && (
              <div id="scan-progress" className="mt-3">
                <Progress value={scanPct ?? 0} className={scanPct === null ? 'animate-pulse' : undefined} />
                <div id="scan-progress-text" className="mt-1.5 text-xs text-muted-foreground tabular-nums">
                  {scanPct === null ? '스캐너가 동작하는 중…' : scanPct < 100 ? `스캔 중… ${scanPct}%` : '스캔한 이미지를 처리하는 중…'}
                </div>
              </div>
            )}

            {progress && (
              <div id="progress-wrap" className="mt-3">
                <Progress id="progress-bar" value={Math.round(progress.value * 100)} />
                <div id="progress-text" className="mt-1.5 text-xs text-muted-foreground">
                  {progress.text}
                </div>
              </div>
            )}
          </section>

          <SplitHandle value={leftPct} onChange={setLeftPct} />

          <div id="output-panel" className="flex min-h-0 min-w-0 flex-col gap-3.5">
            <ResultPanel ref={resultRef} busy={busy} onStatus={setStatus} onDone={notifyDone} onLog={appendLog} onDeskewing={(v) => {
              setBusy(v)
              setDeskewing(v)
            }} />
            <LogConsole
              lines={logs}
              open={logOpen}
              onToggle={() => setLogOpen((v) => !v)}
              onClear={clearLogs}
              onCopy={copyLogs}
              onSave={saveLogs}
            />
          </div>
        </main>

        <footer className="flex h-8 shrink-0 items-center border-t bg-card px-4 text-xs">
          <span
            id="status"
            role="status"
            title={status.text}
            className={cn(
              'min-w-0 truncate',
              status.kind === 'ok' && 'text-emerald-400',
              status.kind === 'error' ? 'text-destructive' : !status.kind && 'text-muted-foreground'
            )}
          >
            {status.text}
          </span>
          <span className="flex-1" />
          <span id="memory" className="shrink-0 pl-4 tabular-nums text-muted-foreground" title="이 앱이 사용 중인 메모리(모든 프로세스 합계)">
            메모리 {memory === null ? '—' : formatSize(memory)}
          </span>
        </footer>
      </div>
      {deskewing && <BusyOverlay text={status.text} onCancel={cancelRun} />}
      <Toaster toasts={toasts} />
    </TooltipProvider>
  )
}
