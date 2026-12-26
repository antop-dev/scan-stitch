import { Dialog } from 'radix-ui'
import { Settings } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { playDone } from '@/lib/sound'
import type { AppSettings } from '@/lib/settings'

interface Props {
  settings: AppSettings
  onChange: (s: AppSettings) => void
}

const OPTIONS: { key: keyof AppSettings; id: string; label: string; sound?: boolean }[] = [
  { key: 'scanSound', id: 'set-scan-sound', label: '스캔 완료 시 소리 알림', sound: true },
  { key: 'stitchSound', id: 'set-stitch-sound', label: '이미지 합치기 완료 시 소리 알림', sound: true },
  { key: 'autoDeskew', id: 'set-auto-deskew', label: '이미지 합친 후 자동 수평보정' },
  { key: 'removeBg', id: 'set-remove-bg', label: '스캐너의 흰 여백 제외하고 합성' },
]

/** 상단 [설정] 버튼과 설정 창. 체크하는 즉시 적용·저장된다 */
export function SettingsButton({ settings, onChange }: Props) {
  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>
        <Button id="btn-settings" variant="outline" size="sm">
          <Settings />
          설정
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <Dialog.Content
          id="settings-dialog"
          className="fixed top-1/2 left-1/2 z-50 w-[min(400px,92vw)] -translate-x-1/2 -translate-y-1/2 rounded-xl border bg-card p-5 shadow-xl outline-none"
        >
          <Dialog.Title className="m-0 text-base font-semibold">설정</Dialog.Title>
          <Dialog.Description className="mt-1 mb-4 text-xs text-muted-foreground">
            바꾸는 즉시 적용되며, 앱을 다시 켜도 유지됩니다.
          </Dialog.Description>

          <div className="flex flex-col gap-3">
            {OPTIONS.map(({ key, id, label, sound }) => (
              <div key={key} className="flex items-center gap-2">
                <Checkbox
                  id={id}
                  checked={settings[key]}
                  onCheckedChange={(v) => {
                    onChange({ ...settings, [key]: v === true })
                    if (sound && v === true) void playDone() // 켤 때 미리 들려준다
                  }}
                />
                <Label htmlFor={id} className="cursor-pointer text-[inherit] font-normal">{label}</Label>
              </div>
            ))}
          </div>

          <div className="mt-5 flex justify-end">
            <Dialog.Close asChild>
              <Button id="btn-settings-close" size="sm">닫기</Button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
