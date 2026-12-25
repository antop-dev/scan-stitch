import { useRef, type KeyboardEvent, type PointerEvent } from 'react'

export const DEFAULT_LEFT_PCT = 30
/** 양쪽 도구 모음이 잘리지 않는 최소 너비(px) */
const MIN_LEFT = 340
const MIN_RIGHT = 440
const HANDLE = 14

/** 왼쪽 | 경계 | 오른쪽 그리드 열. 창이 작아져도 최소 너비를 지킨다 */
export function splitColumns(leftPct: number) {
  return `clamp(${MIN_LEFT}px, ${leftPct}%, calc(100% - ${MIN_RIGHT + HANDLE}px)) ${HANDLE}px minmax(0, 1fr)`
}

interface Props {
  /** 왼쪽 영역 너비 비율(%) */
  value: number
  onChange: (pct: number) => void
}

/** 좌우 영역의 너비를 조절하는 경계 (끌기, 방향키, 더블클릭=기본값) */
export function SplitHandle({ value, onChange }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  /** 끌기 시작 때 포인터와 왼쪽 영역 끝 사이의 간격 (null = 끌고 있지 않음) */
  const grabRef = useRef<number | null>(null)

  const measure = () => {
    const el = ref.current!
    const main = el.parentElement!
    const style = getComputedStyle(main)
    const start = main.getBoundingClientRect().left + parseFloat(style.paddingLeft)
    const total = main.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    return { start, total, left: el.getBoundingClientRect().left - start }
  }
  const setLeft = (px: number, total: number) => {
    const w = Math.max(MIN_LEFT, Math.min(total - MIN_RIGHT - HANDLE, px))
    onChange((w / total) * 100)
  }

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const { start, left } = measure()
    grabRef.current = e.clientX - start - left
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (grabRef.current === null) return
    const { start, total } = measure()
    setLeft(e.clientX - start - grabRef.current, total)
  }
  const stop = () => {
    grabRef.current = null
  }
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const { left, total } = measure()
    setLeft(left + (e.key === 'ArrowLeft' ? -20 : 20), total)
  }

  return (
    <div
      id="split-handle"
      ref={ref}
      role="separator"
      aria-orientation="vertical"
      aria-label="왼쪽/오른쪽 영역 너비 조절"
      aria-valuenow={Math.round(value)}
      tabIndex={0}
      title="끌어서 너비 조절 (더블클릭: 기본값)"
      className="group flex cursor-col-resize touch-none items-center justify-center outline-none select-none"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      onKeyDown={onKeyDown}
      onDoubleClick={() => onChange(DEFAULT_LEFT_PCT)}
    >
      <div className="h-12 w-1 rounded-full bg-muted-foreground/40 transition-colors group-hover:bg-primary group-focus-visible:bg-primary group-active:bg-primary" />
    </div>
  )
}
