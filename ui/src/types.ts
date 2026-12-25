export type StatusKind = 'ok' | 'error'

export interface Item {
  id: number
  name: string
  blob: Blob
  url: string
  width: number
  height: number
  /** 시계 방향 회전각 (0/90/180/270). 원본 픽셀은 그대로 두고 합성할 때 적용한다 */
  rotation: number
  /** scan: 스캐너에서 받은 이미지(메모리에만 있음), file: 디스크 파일에서 올린 이미지 */
  source: 'scan' | 'file'
  note: string
  noteClass: '' | 'ok' | 'bad'
}

export type LogLevel = 'info' | 'ok' | 'warn' | 'error' | 'detail' | 'data'

export interface LogLine {
  id: number
  /** 로그가 기록된 시각 (ms) */
  time: number
  level: LogLevel
  text: string
}

export interface CropRect {
  x: number
  y: number
  w: number
  h: number
}
