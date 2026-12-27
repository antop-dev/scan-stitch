export type ColorChannel = 'r' | 'g' | 'b'
/** 채널마다 기준점(POINTS) 다섯 개의 출력값 */
export type ColorCurves = Record<ColorChannel, number[]>
export type ColorLuts = Record<ColorChannel, Uint8ClampedArray>
export interface ColorPixels {
  width: number
  height: number
  data: Uint8ClampedArray
}
export interface ColorMatch {
  curves: ColorCurves
  /** 같은 그림으로 보고 위치를 맞춰 비교했는지. 아니면 색 분포만 맞춘 것 */
  aligned: boolean
  score: number
  before: number
  after: number
}
declare const ColorAdjust: {
  POINTS: readonly number[]
  identity(): ColorCurves
  isIdentity(curves: ColorCurves): boolean
  buildLuts(curves: ColorCurves): ColorLuts
  applyLuts(data: Uint8ClampedArray, luts: ColorLuts): void
  setPoint(outputs: number[], index: number, value: number): number[]
  reduceYellow(curves: ColorCurves, amount: number): ColorCurves
  matchCurves(image: ColorPixels, reference: ColorPixels): ColorMatch
  estimateCast(data: Uint8ClampedArray): { yellow: boolean; shift: number; share: number }
}
export default ColorAdjust
