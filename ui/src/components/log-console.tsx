import { useEffect, useRef } from 'react'
import { ChevronDown, ChevronUp, ClipboardCopy, Save, Terminal, Trash2 } from 'lucide-react'
import { IconButton } from '@/components/icon-button'
import { cn } from '@/lib/utils'
import type { LogLevel, LogLine } from '@/types'

interface Props {
  lines: LogLine[]
  open: boolean
  onToggle: () => void
  onClear: () => void
  onCopy: () => void
  onSave: () => void
}

const LEVEL_CLASS: Record<LogLevel, string> = {
  info: 'text-foreground',
  ok: 'text-emerald-400',
  warn: 'text-amber-400',
  error: 'text-destructive',
  detail: 'text-muted-foreground',
  data: 'text-muted-foreground/60',
}

const pad = (v: number, n = 2) => String(v).padStart(n, '0')

export function formatTime(t: number) {
  const d = new Date(t)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
}

/** 복사/저장용 평문 */
export function logToText(lines: LogLine[]) {
  return lines.map((l) => `${formatTime(l.time)} [${l.level}] ${l.text}`).join('\n')
}

/** 로그 콘솔 (접기/펼치기) */
export function LogConsole({ lines, open, onToggle, onClear, onCopy, onSave }: Props) {
  const bodyRef = useRef<HTMLDivElement>(null)
  const stickRef = useRef(true)

  // 맨 아래를 보고 있을 때만 새 로그를 따라 내려간다
  useEffect(() => {
    const el = bodyRef.current
    if (open && el && stickRef.current) el.scrollTop = el.scrollHeight
  }, [lines, open])

  const warnCount = lines.filter((l) => l.level === 'warn').length
  const errorCount = lines.filter((l) => l.level === 'error').length
  const empty = lines.length === 0

  return (
    <section id="log-console" className="shrink-0 overflow-hidden rounded-xl border bg-card">
      <div className="flex h-9 items-center gap-2 px-3">
        <button
          id="btn-log-toggle"
          type="button"
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left text-xs font-semibold"
          aria-expanded={open}
          onClick={onToggle}
        >
          <Terminal className="size-4 shrink-0" />
          <span>로그</span>
          {errorCount > 0 && <span className="font-normal text-destructive">오류 {errorCount}</span>}
          {warnCount > 0 && <span className="font-normal text-amber-400">경고 {warnCount}</span>}
          <span className="flex-1" />
          {open ? <ChevronDown className="size-4" /> : <ChevronUp className="size-4" />}
        </button>
        <IconButton id="btn-log-copy" label="로그 전체 복사 (AI 분석용)" variant="ghost" disabled={empty} onClick={onCopy}>
          <ClipboardCopy />
        </IconButton>
        <IconButton id="btn-log-save" label="로그를 텍스트 파일로 저장" variant="ghost" disabled={empty} onClick={onSave}>
          <Save />
        </IconButton>
        <IconButton id="btn-log-clear" label="로그 지우기" variant="ghost" disabled={empty} onClick={onClear}>
          <Trash2 />
        </IconButton>
      </div>
      {open && (
        <div
          id="log-body"
          ref={bodyRef}
          className="h-56 max-h-[35vh] select-text overflow-auto border-t bg-background px-3 py-2 font-mono text-xs leading-relaxed"
          onScroll={(e) => {
            const el = e.currentTarget
            stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
          }}
        >
          {empty ? (
            <div className="text-muted-foreground">
              아직 로그가 없습니다. 이미지를 합치면 이미지별 정보, 쌍별 일치도, 채택/거절 이유가 여기에 기록됩니다.
            </div>
          ) : (
            lines.map((l) => (
              <div key={l.id} className={cn('break-words whitespace-pre-wrap', LEVEL_CLASS[l.level])}>
                <span className="mr-2 text-muted-foreground/70">{formatTime(l.time)}</span>
                {l.text}
              </div>
            ))
          )}
        </div>
      )}
    </section>
  )
}
