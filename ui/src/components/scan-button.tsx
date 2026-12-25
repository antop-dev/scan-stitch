import { useCallback, useEffect, useRef, useState } from 'react'
import { Dialog } from 'radix-ui'
import { Loader2, RefreshCw, ScanLine, Settings } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { IconButton } from '@/components/icon-button'
import { playDone } from '@/lib/sound'

export interface ScanSettings {
  deviceId: string
  dpi: number
  brightness: number
  /** 스캔이나 합치기가 끝나면 효과음 재생 */
  sound: boolean
}

interface Props {
  /** 합성 중 등으로 스캔을 시작할 수 없을 때 */
  disabled: boolean
  scanning: boolean
  onScan: (s: ScanSettings) => void
  onCancel: () => void
  /** 스캐너 관련 안내/오류를 상태 표시줄에 띄운다 */
  onNotice: (msg: string, kind?: 'ok' | 'error') => void
}

const DPI_OPTIONS = [100, 150, 200, 300, 600, 1200]
const KEY = 'scan-stitch.scan'
const DEFAULT_SETTINGS: ScanSettings = { deviceId: '', dpi: 300, brightness: 0, sound: true }

function loadSaved(): ScanSettings {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '{}')
    return {
      deviceId: typeof v.deviceId === 'string' ? v.deviceId : '',
      dpi: DPI_OPTIONS.includes(v.dpi) ? v.dpi : DEFAULT_SETTINGS.dpi,
      brightness: Number.isFinite(v.brightness) ? Math.max(-100, Math.min(100, v.brightness)) : 0,
      sound: typeof v.sound === 'boolean' ? v.sound : DEFAULT_SETTINGS.sound,
    }
  } catch {
    return DEFAULT_SETTINGS
  }
}

/** 완료 효과음이 켜져 있는지 (합치기 완료 때도 같은 설정을 쓴다) */
export const isSoundOn = () => loadSaved().sound

const selectClass = 'h-8 min-w-0 flex-1 rounded-md border bg-background px-2 text-sm disabled:opacity-50'

/** 스캔 | ⚙ 스플릿 버튼. 톱니를 누르면 스캐너 설정 팝업이 열린다 */
export function ScanButton({ disabled, scanning, onScan, onCancel, onNotice }: Props) {
  const [settings, setSettings] = useState<ScanSettings>(loadSaved)
  const [open, setOpen] = useState(false)

  // 팝업 안에서 편집하는 값 (확인을 눌러야 settings 에 반영)
  const [draft, setDraft] = useState<ScanSettings>(settings)
  const [devices, setDevices] = useState<{ id: string; name: string }[]>([])
  const [loading, setLoading] = useState(false)

  const noticeRef = useRef(onNotice)
  noticeRef.current = onNotice

  const persist = (s: ScanSettings) => {
    setSettings(s)
    try {
      localStorage.setItem(KEY, JSON.stringify(s))
    } catch {
      /* 저장 실패는 무시 */
    }
  }

  const refresh = useCallback(async (): Promise<{ id: string; name: string }[]> => {
    setLoading(true)
    try {
      const list = await window.scanApi.listScanners()
      setDevices(list)
      return list
    } catch (e) {
      noticeRef.current('스캐너 목록을 가져오지 못했습니다: ' + (e as Error).message, 'error')
      return []
    } finally {
      setLoading(false)
    }
  }, [])

  // 시작할 때 한 번 찾아서, 저장된 스캐너가 없으면 첫 번째를 기본으로 쓴다
  useEffect(() => {
    void refresh().then((list) => {
      setSettings((cur) => {
        if (list.some((d) => d.id === cur.deviceId)) return cur
        const next = { ...cur, deviceId: list[0]?.id ?? '' }
        try {
          localStorage.setItem(KEY, JSON.stringify(next))
        } catch {
          /* 무시 */
        }
        return next
      })
    })
  }, [refresh])

  const openSettings = () => {
    setDraft(settings)
    setOpen(true)
    void refresh().then((list) => {
      setDraft((cur) => (list.length && !list.some((d) => d.id === cur.deviceId) ? { ...cur, deviceId: list[0].id } : cur))
    })
  }

  const save = () => {
    persist(draft)
    setOpen(false)
  }

  const startScan = () => {
    if (!settings.deviceId) {
      onNotice('스캐너가 선택되지 않았습니다. 톱니 버튼에서 스캐너를 선택하세요.', 'error')
      openSettings()
      return
    }
    onScan(settings)
  }

  return (
    <>
      <div className="inline-flex">
        {scanning ? (
          <Button id="btn-scan-cancel" size="sm" variant="destructive" className="rounded-r-none" onClick={onCancel}>
            <Loader2 className="animate-spin" />
            취소
          </Button>
        ) : (
          <Button id="btn-scan" size="sm" className="rounded-r-none" disabled={disabled} onClick={startScan}>
            <ScanLine />
            스캔
          </Button>
        )}
        <Button
          id="btn-scan-settings"
          size="icon-sm"
          variant={scanning ? 'destructive' : 'default'}
          className="rounded-l-none border-l border-background/30"
          title="스캐너 설정"
          aria-label="스캐너 설정"
          disabled={disabled || scanning}
          onClick={openSettings}
        >
          <Settings />
        </Button>
      </div>

      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
          <Dialog.Content
            id="scan-settings-dialog"
            className="fixed top-1/2 left-1/2 z-50 w-[min(440px,92vw)] -translate-x-1/2 -translate-y-1/2 rounded-xl border bg-card p-5 shadow-xl outline-none"
          >
            <Dialog.Title className="m-0 text-base font-semibold">스캐너 설정</Dialog.Title>
            <Dialog.Description className="mt-1 mb-4 text-xs text-muted-foreground">
              스캔할 때 사용할 스캐너와 해상도, 밝기, 완료 효과음을 정합니다.
            </Dialog.Description>

            <div className="flex flex-col gap-3">
              <div className="flex items-center gap-2">
                <Label htmlFor="scan-device" className="w-14 shrink-0 text-[inherit] font-normal">스캐너</Label>
                <select
                  id="scan-device"
                  className={selectClass}
                  value={draft.deviceId}
                  disabled={loading}
                  onChange={(e) => setDraft({ ...draft, deviceId: e.target.value })}
                >
                  {devices.length === 0 && <option value="">{loading ? '검색 중…' : '스캐너 없음'}</option>}
                  {devices.map((d) => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </select>
                <IconButton
                  id="btn-refresh-scanners"
                  label="스캐너 목록 새로고침"
                  variant="outline"
                  disabled={loading}
                  onClick={() => void refresh()}
                >
                  <RefreshCw className={loading ? 'animate-spin' : undefined} />
                </IconButton>
              </div>

              <div className="flex items-center gap-2">
                <Label htmlFor="scan-dpi" className="w-14 shrink-0 text-[inherit] font-normal">해상도</Label>
                <select
                  id="scan-dpi"
                  className={selectClass}
                  value={draft.dpi}
                  onChange={(e) => setDraft({ ...draft, dpi: Number(e.target.value) })}
                >
                  {DPI_OPTIONS.map((v) => (
                    <option key={v} value={v}>{v} DPI</option>
                  ))}
                </select>
              </div>

              <div className="flex items-center gap-2">
                <Label htmlFor="scan-brightness" className="w-14 shrink-0 text-[inherit] font-normal">밝기</Label>
                <input
                  id="scan-brightness"
                  type="range"
                  min={-100}
                  max={100}
                  step={5}
                  value={draft.brightness}
                  className="min-w-0 flex-1 accent-primary"
                  title="더블클릭: 기본값(0)"
                  onChange={(e) => setDraft({ ...draft, brightness: Number(e.target.value) })}
                  onDoubleClick={() => setDraft({ ...draft, brightness: 0 })}
                />
                <span className="w-10 text-right tabular-nums">
                  {draft.brightness > 0 ? '+' : ''}{draft.brightness}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <Label htmlFor="scan-sound" className="w-14 shrink-0 text-[inherit] font-normal">효과음</Label>
                <Checkbox
                  id="scan-sound"
                  checked={draft.sound}
                  onCheckedChange={(v) => {
                    setDraft({ ...draft, sound: v === true })
                    if (v === true) void playDone() // 켤 때 미리 들려준다
                  }}
                />
                <Label htmlFor="scan-sound" className="text-[inherit] font-normal">스캔·합치기가 완료되면 소리로 알림</Label>
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <Button id="btn-scan-settings-cancel" variant="outline" size="sm" onClick={() => setOpen(false)}>
                취소
              </Button>
              <Button id="btn-scan-settings-ok" size="sm" onClick={save}>
                확인
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  )
}
