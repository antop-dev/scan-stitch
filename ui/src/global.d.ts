/// <reference types="vite/client" />

interface ScanApi {
  /** single 이 true 면 한 장만 고를 수 있다 */
  openImages(single?: boolean): Promise<{ name: string; data: Uint8Array }[]>
  /** 클립보드의 이미지. 없으면 null */
  readClipboardImage(): Promise<{ name: string; data: Uint8Array } | null>
  /** http(s) 주소의 이미지를 내려받는다 */
  fetchImage(url: string): Promise<{ name: string; data: Uint8Array }>
  listScanners(): Promise<{ id: string; name: string }[]>
  scanImage(opts: { deviceId: string; dpi: number; brightness: number }): Promise<Uint8Array>
  /** 스캔 진행률(0~100, TWAIN 만). 구독을 끝내는 함수를 돌려준다 */
  onScanProgress(callback: (percent: number) => void): () => void
  getMemory(): Promise<number>
  cancelScan(): Promise<void>
  chooseSavePath(defaultName: string): Promise<string | null>
  writeFile(filePath: string, bytes: Uint8Array): Promise<boolean>
  copyImage(bytes: Uint8Array): Promise<boolean>
  copyText(text: string): Promise<boolean>
  saveText(defaultName: string, text: string): Promise<string | null>
  showInFolder(filePath: string): Promise<void>
}

interface Window {
  scanApi: ScanApi
  /** 자동화 테스트용 진입점 */
  scanApp: Record<string, unknown>
}
