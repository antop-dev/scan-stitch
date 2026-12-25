/// <reference types="vite/client" />

interface ScanApi {
  openImages(): Promise<{ name: string; data: Uint8Array }[]>
  listScanners(): Promise<{ id: string; name: string }[]>
  scanImage(opts: { deviceId: string; dpi: number; brightness: number }): Promise<Uint8Array>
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
