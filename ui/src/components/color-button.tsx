import { useEffect, useMemo, useRef, useState } from 'react'
import { Popover } from 'radix-ui'
import { ClipboardPaste, ImageUp, Link, Palette } from 'lucide-react'
import ColorAdjust, {
  type ColorChannel, type ColorCurves, type ColorLuts, type ColorMatch, type ColorPixels,
} from '../../../src/color-adjust.js'
import { Button } from '@/components/ui/button'
import { CHANNELS, CurveEditor } from '@/components/curve-editor'
import { IconButton } from '@/components/icon-button'
import { guessMime, shrunkPixels } from '@/lib/images'
import { cn } from '@/lib/utils'

/** 기준 이미지와 비교할 때 쓰는 축소본의 긴 변(px) */
const MATCH_DIM = 400
/** [누런기 줄이기]를 한 번 누를 때 옮기는 양 (1 = 심하게 누런 스캔에 맞는 양) */
const YELLOW_STEP = 0.25
export const COLOR_FILTER_ID = 'color-preview-filter'

const toTable = (lut: Uint8ClampedArray) => Array.from(lut, (v) => (v / 255).toFixed(4)).join(' ')

interface ReferenceFile {
  name: string
  data: Uint8Array | Blob
}

interface Props {
  /** 누런기가 의심될 때 아이콘을 노랗게 강조한다 */
  highlight: boolean
  disabled: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 비교에 쓸 결과 이미지의 축소본 */
  getPixels: (maxDim: number) => ColorPixels
  onMatched: (name: string, match: ColorMatch) => void
  onApply: (luts: ColorLuts, curves: ColorCurves) => void
}

/**
 * 결과 툴바의 [색보정]. 열려 있는 동안 결과 캔버스가 아래 SVG 필터(COLOR_FILTER_ID)를 걸어 미리 보여주고,
 * [적용]을 눌러야 같은 변환표로 실제 픽셀을 바꾼다. 필요한 곡선은 이미지마다 다르므로 저장하지 않으며,
 * 적용하거나 새 결과가 나오면(ResultPanel 이 key 를 바꾼다) 처음 상태로 돌아간다
 */
export function ColorButton({ highlight, disabled, open, onOpenChange, getPixels, onMatched, onApply }: Props) {
  const [curves, setCurves] = useState(ColorAdjust.identity)
  const [channel, setChannel] = useState<ColorChannel>('r')
  const [matching, setMatching] = useState(false)
  const [urlOpen, setUrlOpen] = useState(false)
  const [url, setUrl] = useState('')
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null)
  const luts = useMemo(() => ColorAdjust.buildLuts(curves), [curves])
  /** 비교하는 동안 창을 닫았으면 결과를 버린다 */
  const openRef = useRef(open)
  openRef.current = open

  const edit = (next: ColorCurves) => {
    setCurves(next)
    setNote(null)
  }

  /** getFile 로 얻은 기준 이미지에 곡선을 맞춘다. 고르기를 취소했으면 getFile 이 빈 값을 돌려준다 */
  const matchReference = async (getFile: () => Promise<ReferenceFile | undefined>) => {
    setMatching(true)
    try {
      const file = await getFile()
      if (!file || !openRef.current) return
      const bmp = await createImageBitmap(new Blob([file.data as BlobPart], { type: guessMime(file.name) })).catch(() => {
        throw new Error('이미지로 읽을 수 없는 파일입니다.')
      })
      const reference = shrunkPixels(bmp, MATCH_DIM)
      bmp.close()
      const match = ColorAdjust.matchCurves(getPixels(MATCH_DIM), reference)
      setCurves(match.curves)
      onMatched(file.name, match)
      if (!match.aligned) {
        setNote({ text: '같은 그림을 찾지 못해 전체 색 분포만 맞췄습니다. 결과가 어색할 수 있습니다.', bad: true })
      } else if (ColorAdjust.isIdentity(match.curves)) {
        setNote({ text: '이미 기준 이미지와 비슷해 바꿀 것이 없습니다.' })
      } else {
        setNote({ text: `"${file.name}"에 맞췄습니다. 평균 색 차이 ${match.before.toFixed(1)} → ${match.after.toFixed(1)}` })
      }
    } catch (e) {
      const message = (e as Error).message.replace(/^Error invoking remote method '[^']*': (Error: )?/, '')
      setNote({ text: '기준 이미지를 쓸 수 없습니다: ' + message, bad: true })
    } finally {
      setMatching(false)
    }
  }

  const matchFile = () => matchReference(async () => (await window.scanApi.openImages(true))[0])
  const matchClipboard = () =>
    matchReference(async () => {
      const file = await window.scanApi.readClipboardImage()
      if (!file) throw new Error('클립보드에 이미지가 없습니다.')
      return file
    })
  const matchUrl = () => matchReference(() => window.scanApi.fetchImage(url))

  // 창이 열려 있는 동안에는 Ctrl+V 로도 붙여넣는다. 이미지가 없으면 그대로 두어 URL 칸에 글자를 붙여넣을 수 있다
  const pasteRef = useRef<(file: File) => void>(() => {})
  pasteRef.current = (file) => {
    if (!matching) void matchReference(async () => ({ name: file.name, data: file }))
  }
  useEffect(() => {
    if (!open) return
    const onPaste = (e: ClipboardEvent) => {
      const file = Array.from(e.clipboardData?.files ?? []).find((f) => f.type.startsWith('image/'))
      if (!file) return
      e.preventDefault()
      pasteRef.current(file)
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  }, [open])

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <IconButton
          id="btn-color"
          label={highlight ? '색보정 (누런기가 있는 것 같습니다)' : '색보정 (빨강/초록/파랑 곡선 조절, 기준 이미지에 맞추기)'}
          variant="outline"
          className={highlight ? 'border-amber-400 text-amber-400 hover:text-amber-400' : undefined}
          disabled={disabled}
        >
          <Palette />
        </IconButton>
      </Popover.Trigger>
      <svg width="0" height="0" className="absolute" aria-hidden="true">
        <filter id={COLOR_FILTER_ID} x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
          <feComponentTransfer>
            <feFuncR type="table" tableValues={toTable(luts.r)} />
            <feFuncG type="table" tableValues={toTable(luts.g)} />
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
          className="z-50 w-88 rounded-xl border bg-card p-4 shadow-xl outline-none"
        >
          <p id="color-match-label" className="mt-0 mb-1.5 text-sm font-medium">기준 이미지에 맞추기</p>
          <div className="flex gap-1.5" role="group" aria-labelledby="color-match-label">
            <Button id="btn-color-match" variant="outline" size="sm" className="flex-auto gap-1 has-[>svg]:px-1.5" disabled={matching} title="이미지 파일을 고릅니다" onClick={matchFile}>
              <ImageUp />
              파일 업로드
            </Button>
            <Button id="btn-color-match-paste" variant="outline" size="sm" className="flex-auto gap-1 has-[>svg]:px-1.5" disabled={matching} title="클립보드의 이미지를 붙여넣습니다 (Ctrl+V)" onClick={matchClipboard}>
              <ClipboardPaste />
              붙여넣기
            </Button>
            <Button id="btn-color-match-url" variant={urlOpen ? 'secondary' : 'outline'} size="sm" className="flex-auto gap-1 has-[>svg]:px-1.5" disabled={matching} aria-expanded={urlOpen} title="인터넷 이미지의 주소를 입력합니다" onClick={() => setUrlOpen(!urlOpen)}>
              <Link />
              URL 입력
            </Button>
          </div>
          {urlOpen && (
            <form
              className="mt-1.5 flex gap-1.5"
              onSubmit={(e) => {
                e.preventDefault()
                if (!matching && url.trim()) void matchUrl()
              }}
            >
              <input
                id="color-match-url"
                type="text"
                inputMode="url"
                aria-label="기준 이미지 URL"
                placeholder="https://…"
                autoFocus
                spellCheck={false}
                value={url}
                className="h-8 min-w-0 flex-1 rounded-md border bg-transparent px-2 text-sm outline-none focus-visible:border-ring"
                onChange={(e) => setUrl(e.target.value)}
              />
              <Button id="btn-color-match-url-ok" type="submit" size="sm" disabled={matching || !url.trim()}>맞추기</Button>
            </form>
          )}
          <p id="color-note" className={cn('mt-1.5 mb-3 text-xs break-words', note?.bad && !matching ? 'text-amber-400' : 'text-muted-foreground')}>
            {matching ? '비교하는 중…' : (note?.text ?? '공식 이미지처럼 색이 맞는 그림을 넣으면 비슷해지는 곡선을 찾아 줍니다.')}
          </p>
          <div className="mb-2 flex items-center gap-1" role="group" aria-label="채널">
            {CHANNELS.map((c) => (
              <Button
                key={c.key}
                id={`color-channel-${c.key}`}
                variant={channel === c.key ? 'secondary' : 'ghost'}
                size="sm"
                aria-pressed={channel === c.key}
                onClick={() => setChannel(c.key)}
              >
                <svg viewBox="0 0 8 8" className={cn('size-2!', c.fill)} aria-hidden="true"><circle cx="4" cy="4" r="4" /></svg>
                {c.name}
              </Button>
            ))}
          </div>
          <CurveEditor channel={channel} curves={curves} luts={luts} onChange={edit} />
          <p className="mt-2 mb-0 text-xs text-muted-foreground">
            점을 위로 끌면 그 밝기에서 색이 강해지고, 아래로 끌면 약해집니다.
          </p>
          <div className="mt-3 flex gap-2">
            <Button id="btn-color-yellow" variant="outline" size="sm" title="파랑 곡선을 조금 올립니다. 여러 번 누를 수 있습니다" onClick={() => edit(ColorAdjust.reduceYellow(curves, YELLOW_STEP))}>
              누런기 줄이기
            </Button>
            <Button id="btn-color-reset" variant="outline" size="sm" disabled={ColorAdjust.isIdentity(curves)} onClick={() => edit(ColorAdjust.identity())}>
              초기화
            </Button>
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <Popover.Close asChild>
              <Button id="btn-color-cancel" variant="outline" size="sm">취소</Button>
            </Popover.Close>
            <Button
              id="btn-color-apply"
              size="sm"
              disabled={matching || ColorAdjust.isIdentity(curves)}
              onClick={() => {
                onApply(luts, curves)
                edit(ColorAdjust.identity())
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
