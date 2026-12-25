import { CircleCheck } from 'lucide-react'

export interface Toast {
  id: number
  text: string
}

/** 오른쪽 위에 잠깐 나타나는 알림. 아래쪽 버튼을 가리지 않도록 클릭은 그대로 통과시킨다 */
export function Toaster({ toasts }: { toasts: Toast[] }) {
  return (
    <div
      id="toasts"
      aria-live="polite"
      className="pointer-events-none fixed top-4 right-4 z-[70] flex w-96 max-w-[calc(100vw-2rem)] flex-col items-end gap-2"
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          className="flex max-w-full animate-in items-start gap-2 rounded-lg border border-emerald-500/50 bg-popover px-3.5 py-2.5 text-sm text-popover-foreground shadow-lg duration-200 fade-in slide-in-from-right-4"
        >
          <CircleCheck className="mt-0.5 size-4 shrink-0 text-emerald-400" />
          <span className="line-clamp-4 min-w-0 break-words">{t.text}</span>
        </div>
      ))}
    </div>
  )
}
