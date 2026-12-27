export interface ColorAmounts {
  /** 중간 톤의 파랑 강도(%). 0 = 그대로, 음수 = 노란 쪽 */
  blue: number
  /** 대비 완화 강도(%). 0 = 그대로, 음수 = 대비를 더 세게 */
  soften: number
}
export interface ColorLuts {
  rg: Uint8ClampedArray
  b: Uint8ClampedArray
}
declare const ColorAdjust: {
  buildLuts(amounts: ColorAmounts): ColorLuts
  applyLuts(data: Uint8ClampedArray, luts: ColorLuts): void
  MIN_AMOUNT: number
  MAX_AMOUNT: number
}
export default ColorAdjust
