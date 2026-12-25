import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, CircleCheck, CircleX, FileImage, RotateCcw, RotateCw, Save, ScanLine, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { formatSize } from '@/lib/images'
import type { Item } from '@/types'

interface Props {
  items: Item[]
  busy: boolean
  onRemove: (id: number) => void
  onRotate: (id: number, dir: 'left' | 'right') => void
  onSave: (id: number) => void
}

/** 이미지 바둑판. 자세한 정보와 버튼은 마우스를 올렸을 때(또는 키보드 포커스) 나타난다 */
function Viewer({ items, index, onIndex, onClose }: { items: Item[]; index: number; onIndex: (i: number) => void; onClose: () => void }) {
  const item = items[index]

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowLeft' && index > 0) onIndex(index - 1)
      else if (e.key === 'ArrowRight' && index < items.length - 1) onIndex(index + 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [index, items.length, onIndex, onClose])

  if (!item) return null
  const swap = item.rotation % 180 !== 0
  const w = swap ? item.height : item.width
  const h = swap ? item.width : item.height
  return (
    <div
      id="image-viewer"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/90"
      onClick={onClose}
    >
      {/* 90도 회전 시 가로/세로 한계를 바꿔 화면 안에 맞춘다 */}
      <img
        src={item.url}
        alt={item.name}
        className="object-contain"
        style={{
          maxWidth: swap ? '82vh' : '92vw',
          maxHeight: swap ? '92vw' : '82vh',
          transform: `rotate(${item.rotation}deg)`,
        }}
        onClick={(e) => e.stopPropagation()}
      />
      <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between gap-3 bg-gradient-to-b from-black/80 to-transparent px-4 pt-3 pb-8 text-white">
        <div className="min-w-0">
          <div className="truncate font-semibold">{item.name}</div>
          <div className="text-xs text-white/70">
            {[w ? `${w} × ${h}px` : '', formatSize(item.blob.size), `${index + 1} / ${items.length}`].filter(Boolean).join(' · ')}
          </div>
        </div>
        <Button
          variant="outline"
          size="icon-sm"
          className="pointer-events-auto bg-background/80"
          title="닫기 (Esc)"
          aria-label="닫기"
          onClick={onClose}
        >
          <X />
        </Button>
      </div>
      {index > 0 && (
        <Button
          variant="outline"
          size="icon"
          className="absolute left-4 top-1/2 -translate-y-1/2 bg-background/80"
          title="이전 (←)"
          aria-label="이전 이미지"
          onClick={(e) => { e.stopPropagation(); onIndex(index - 1) }}
        >
          <ChevronLeft />
        </Button>
      )}
      {index < items.length - 1 && (
        <Button
          variant="outline"
          size="icon"
          className="absolute right-4 top-1/2 -translate-y-1/2 bg-background/80"
          title="다음 (→)"
          aria-label="다음 이미지"
          onClick={(e) => { e.stopPropagation(); onIndex(index + 1) }}
        >
          <ChevronRight />
        </Button>
      )}
    </div>
  )
}

export function FileList({ items, busy, onRemove, onRotate, onSave }: Props) {
  const [viewIndex, setViewIndex] = useState<number | null>(null)
  // 보고 있던 이미지가 삭제되어 범위를 벗어나면 닫는다
  useEffect(() => {
    if (viewIndex !== null && viewIndex >= items.length) setViewIndex(items.length ? items.length - 1 : null)
  }, [items.length, viewIndex])

  return (
    <>
      <ul id="file-list" className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-2 p-0">
      {items.map((item, index) => {
        const swap = item.rotation % 180 !== 0
        const dims = item.width ? `${swap ? item.height : item.width} × ${swap ? item.width : item.height}px` : ''
        return (
          <li
            key={item.id}
            className="group relative aspect-square cursor-zoom-in overflow-hidden rounded-lg border bg-black"
            onClick={() => setViewIndex(index)}
          >
            <img
              src={item.url}
              alt={item.name}
              className="size-full object-contain"
              style={{ transform: `rotate(${item.rotation}deg)` }}
            />

            {/* 항상 보이는 표시: 출처 / 합성 결과 */}
            <span
              className="absolute top-1.5 left-1.5 inline-flex items-center gap-1 rounded bg-black/65 px-1.5 py-0.5 text-[11px] text-white"
              title={item.source === 'scan' ? '스캐너에서 받은 이미지 (메모리에만 있으며 앱을 닫으면 사라집니다)' : '파일에서 올린 이미지'}
            >
              {item.source === 'scan' ? <ScanLine className="size-3" /> : <FileImage className="size-3" />}
              {item.source === 'scan' ? '스캔' : '파일'}
            </span>
            {item.note && (
              <span
                role="img"
                aria-label={item.note}
                title={item.note}
                className={
                  'item-note absolute top-1.5 right-1.5 rounded-full bg-black/65 p-0.5 ' +
                  (item.noteClass === 'bad' ? 'text-destructive' : 'text-emerald-400')
                }
              >
                {item.noteClass === 'bad' ? <CircleX className="size-5" /> : <CircleCheck className="size-5" />}
              </span>
            )}

            {/* 마우스를 올리면 나타나는 정보/버튼 */}
            <div
              className="absolute inset-x-0 bottom-0 flex cursor-default flex-col gap-1 bg-gradient-to-t from-black/85 via-black/70 to-transparent px-2 pt-6 pb-1.5 text-white opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="truncate text-xs font-semibold" title={item.name}>{item.name}</div>
              <div className="text-[11px] text-white/80">
                {[dims, formatSize(item.blob.size)].filter(Boolean).join(' · ')}
              </div>
              <div className="flex justify-end gap-1">
                <Button
                  variant="outline"
                  size="icon-sm"
                  className="size-7 bg-background/80"
                  title="왼쪽으로 회전"
                  aria-label="왼쪽으로 회전"
                  disabled={busy}
                  onClick={() => onRotate(item.id, 'left')}
                >
                  <RotateCcw />
                </Button>
                <Button
                  variant="outline"
                  size="icon-sm"
                  className="size-7 bg-background/80"
                  title="오른쪽으로 회전"
                  aria-label="오른쪽으로 회전"
                  disabled={busy}
                  onClick={() => onRotate(item.id, 'right')}
                >
                  <RotateCw />
                </Button>
                {item.source === 'scan' && (
                  <Button
                    variant="outline"
                    size="icon-sm"
                    className="size-7 bg-background/80"
                    title="스캔한 이미지 저장"
                    aria-label="스캔한 이미지 저장"
                    disabled={busy}
                    onClick={() => onSave(item.id)}
                  >
                    <Save />
                  </Button>
                )}
                <Button
                  variant="outline"
                  size="icon-sm"
                  className="size-7 bg-background/80 hover:border-destructive hover:text-destructive"
                  title="목록에서 제거"
                  aria-label="목록에서 제거"
                  disabled={busy}
                  onClick={() => onRemove(item.id)}
                >
                  <X />
                </Button>
              </div>
            </div>
          </li>
        )
      })}
      </ul>
      {viewIndex !== null && (
        <Viewer items={items} index={viewIndex} onIndex={setViewIndex} onClose={() => setViewIndex(null)} />
      )}
    </>
  )
}
