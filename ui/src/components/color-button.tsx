import { useMemo, useState } from 'react'
import { Popover } from 'radix-ui'
import { Palette } from 'lucide-react'
import ColorAdjust, { type ColorAmounts, type ColorLuts } from '../../../src/color-adjust.js'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/icon-button'
import { Label } from '@/components/ui/label'

const KEY = 'scan-stitch.color'
/** 누렇게 나온 스캔에 맞춘 기본값 */
const DEFAULTS: ColorAmounts = { blue: 100, soften: 0 }
const { MIN_AMOUNT, MAX_AMOUNT } = ColorAdjust
export const COLOR_FILTER_ID = 'color-preview-filter'

const SLIDERS: { key: keyof ColorAmounts; id: string; label: string; hint: string }[] = [
  { key: 'blue', id: 'color-blue', label: '누런기 제거', hint: '중간 톤에 파랑을 더합니다. 음수면 반대로 노랗게 합니다.' },
  { key: 'soften', id: 'color-soften', label: '대비 완화', hint: '어두운 곳은 밝게, 밝은 곳은 어둡게 합니다. 음수면 대비가 세집니다.' },
]

function load(): ColorAmounts {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '{}')
    const pick = (k: keyof ColorAmounts) =>
      Number.isFinite(v[k]) && v[k] >= MIN_AMOUNT && v[k] <= MAX_AMOUNT ? (v[k] as number) : DEFAULTS[k]
    return { blue: pick('blue'), soften: pick('soften') }
  } catch {
    return DEFAULTS
  }
}

const toTable = (lut: Uint8ClampedArray) => Array.from(lut, (v) => (v / 255).toFixed(4)).join(' ')

interface Props {
  disabled: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  onApply: (luts: ColorLuts, amounts: ColorAmounts) => void
}

/**
 * 결과 툴바의 [색보정]. 열려 있는 동안 결과 캔버스가 아래 SVG 필터(COLOR_FILTER_ID)를 걸어 미리 보여주고,
 * [적용]을 눌러야 같은 변환표로 실제 픽셀을 바꾼다. 마지막 값은 기억해 둔다
 */
export function ColorButton({ disabled, open, onOpenChange, onApply }: Props) {
  const [amounts, setAmounts] = useState(load)
  const luts = useMemo(() => ColorAdjust.buildLuts(amounts), [amounts])

  const change = (next: ColorAmounts) => {
    setAmounts(next)
    try {
      localStorage.setItem(KEY, JSON.stringify(next))
    } catch {
      /* 저장 실패는 무시 */
    }
  }

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <IconButton
          id="btn-color"
          label="색보정 (누렇게 나온 색과 대비를 조절합니다)"
          variant="outline"
          disabled={disabled}
        >
          <Palette />
        </IconButton>
      </Popover.Trigger>
      <svg width="0" height="0" className="absolute" aria-hidden="true">
        <filter id={COLOR_FILTER_ID} x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
          <feComponentTransfer>
            <feFuncR type="table" tableValues={toTable(luts.rg)} />
            <feFuncG type="table" tableValues={toTable(luts.rg)} />
            <feFuncB type="table" tableValues={toTable(luts.b)} />
          </feComponentTransfer>
        </filter>
      </svg>
      <Popover.Portal>
        <Popover.Content
          id="color-popover"
          aria-label="색 보정"
          align="end"
          sideOffset={6}
          collisionPadding={8}
          className="z-50 w-80 rounded-xl border bg-card p-4 shadow-xl outline-none"
        >
          <div className="flex flex-col gap-3">
            {SLIDERS.map(({ key, id, label, hint }) => (
              <div key={key}>
                <div className="flex items-center gap-2">
                  <Label htmlFor={id} className="w-20 shrink-0 text-[inherit] font-normal">{label}</Label>
                  <input
                    id={id}
                    type="range"
                    min={MIN_AMOUNT}
                    max={MAX_AMOUNT}
                    step={5}
                    value={amounts[key]}
                    className="min-w-0 flex-1 accent-primary"
                    onChange={(e) => change({ ...amounts, [key]: Number(e.target.value) })}
                    onDoubleClick={() => change({ ...amounts, [key]: DEFAULTS[key] })}
                  />
                  <span className="w-12 text-right font-semibold tabular-nums">{amounts[key]}%</span>
                </div>
                <p className="mt-1 mb-0 text-xs text-muted-foreground">{hint}</p>
              </div>
            ))}
          </div>
          <p className="mt-3 mb-0 text-xs text-muted-foreground">
            0%는 원본 그대로입니다. 결과 화면에서 미리 보고 [적용]을 누르세요.
          </p>
          <div className="mt-3 flex justify-end gap-2">
            <Button id="btn-color-default" variant="outline" size="sm" className="mr-auto" onClick={() => change(DEFAULTS)}>
              기본값
            </Button>
            <Popover.Close asChild>
              <Button id="btn-color-cancel" variant="outline" size="sm">취소</Button>
            </Popover.Close>
            <Button
              id="btn-color-apply"
              size="sm"
              disabled={amounts.blue === 0 && amounts.soften === 0}
              onClick={() => {
                onApply(luts, amounts)
                onOpenChange(false)
              }}
            >
              적용
            </Button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
