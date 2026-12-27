import { useRef, type KeyboardEvent, type PointerEvent } from 'react'
import ColorAdjust, { type ColorChannel, type ColorCurves, type ColorLuts } from '../../../src/color-adjust.js'

const { POINTS } = ColorAdjust
const W = 288
const H = 200
const PAD = 8
const px = (v: number) => PAD + (v / 255) * (W - PAD * 2)
const py = (v: number) => H - PAD - (v / 255) * (H - PAD * 2)

export const CHANNELS: { key: ColorChannel; name: string; stroke: string; fill: string }[] = [
  { key: 'r', name: '빨강', stroke: 'stroke-red-400', fill: 'fill-red-400' },
  { key: 'g', name: '초록', stroke: 'stroke-green-400', fill: 'fill-green-400' },
  { key: 'b', name: '파랑', stroke: 'stroke-blue-400', fill: 'fill-blue-400' },
]

interface Props {
  channel: ColorChannel
  curves: ColorCurves
  luts: ColorLuts
  onChange: (curves: ColorCurves) => void
}

/** 고른 채널의 곡선을 위아래로 끌어 조절한다. 가로는 입력 밝기, 세로는 출력 밝기이고 양 끝(0, 255)은 고정이다 */
export function CurveEditor({ channel, curves, luts, onChange }: Props) {
  const svgRef = useRef<SVGSVGElement>(null)
  const dragRef = useRef<number | null>(null)
  const active = CHANNELS.find((c) => c.key === channel)!
  const outputs = curves[channel]
  const set = (i: number, v: number) => onChange({ ...curves, [channel]: ColorAdjust.setPoint(outputs, i, v) })

  const toValue = (e: PointerEvent) => {
    const r = svgRef.current!.getBoundingClientRect()
    const x = ((e.clientX - r.left) * W) / r.width
    const y = ((e.clientY - r.top) * H) / r.height
    return { x, v: ((H - PAD - y) / (H - PAD * 2)) * 255 }
  }
  const onDown = (e: PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return
    // 점을 정확히 누르지 않아도 가로로 가장 가까운 점을 잡는다
    const { x } = toValue(e)
    const near = POINTS.reduce((best, p, i) => (Math.abs(px(p) - x) < Math.abs(px(POINTS[best]) - x) ? i : best), 0)
    dragRef.current = near
    e.currentTarget.setPointerCapture(e.pointerId)
    set(near, toValue(e).v)
  }
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    if (dragRef.current !== null) set(dragRef.current, toValue(e).v)
  }
  const onUp = () => {
    dragRef.current = null
  }
  const onKey = (e: KeyboardEvent, i: number) => {
    const step = e.shiftKey ? 10 : 1
    const d = { ArrowUp: step, ArrowRight: step, ArrowDown: -step, ArrowLeft: -step }[e.key]
    if (!d) return
    e.preventDefault()
    set(i, outputs[i] + d)
  }

  const line = (lut: Uint8ClampedArray) => Array.from(lut, (v, i) => `${px(i).toFixed(1)},${py(v).toFixed(1)}`).join(' ')

  return (
    <div>
      <svg
        id="color-curve"
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="block w-full cursor-ns-resize touch-none rounded-md border bg-background"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
      >
        {POINTS.map((p) => (
          <line key={p} x1={px(p)} x2={px(p)} y1={PAD} y2={H - PAD} className="stroke-border" />
        ))}
        <line x1={px(0)} y1={py(0)} x2={px(255)} y2={py(255)} className="stroke-muted-foreground/50" strokeDasharray="4 4" />
        {CHANNELS.filter((c) => c.key !== channel).map((c) => (
          <polyline key={c.key} points={line(luts[c.key])} fill="none" className={c.stroke} strokeWidth={1} opacity={0.4} />
        ))}
        <polyline points={line(luts[channel])} fill="none" className={active.stroke} strokeWidth={2} />
        {POINTS.map((p, i) => (
          <circle
            key={p}
            id={`curve-point-${i}`}
            role="slider"
            tabIndex={0}
            aria-label={`${active.name} 입력 ${p}의 출력`}
            aria-orientation="vertical"
            aria-valuemin={0}
            aria-valuemax={255}
            aria-valuenow={outputs[i]}
            cx={px(p)}
            cy={py(outputs[i])}
            r={5}
            strokeWidth={2}
            className={`${active.fill} stroke-background outline-none focus-visible:stroke-foreground`}
            onKeyDown={(e) => onKey(e, i)}
          />
        ))}
      </svg>
      <div id="color-values" className="mt-1 flex justify-between text-[11px] tabular-nums text-muted-foreground">
        {POINTS.map((p, i) => (
          <span key={p} className={outputs[i] !== p ? 'text-foreground' : undefined}>
            {p}→{outputs[i]}
          </span>
        ))}
      </div>
    </div>
  )
}
