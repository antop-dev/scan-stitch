import { LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'

/** 화면 전체를 반투명하게 덮고 작업 중임을 보여준다. 설정 창이 열려 있으면 body 의 클릭이 막히므로 pointer-events-auto 로 [취소]를 살려 둔다 */
export function BusyOverlay({ text, onCancel }: { text: string; onCancel: () => void }) {
  return (
    <div
      id="busy-overlay"
      className="pointer-events-auto fixed inset-0 z-[60] flex items-center justify-center bg-background/60 backdrop-blur-[2px]"
    >
      <div className="flex min-w-64 flex-col items-center gap-3 rounded-xl border bg-card px-8 py-6 shadow-xl">
        <LoaderCircle className="size-10 animate-spin text-primary" />
        <span className="tabular-nums">{text}</span>
        <Button id="btn-overlay-cancel" variant="outline" size="sm" onClick={onCancel}>
          취소
        </Button>
      </div>
    </div>
  )
}
