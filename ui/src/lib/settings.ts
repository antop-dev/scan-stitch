/** 앱 설정 (상단 [설정] 창). 스캐너 설정은 scan-button.tsx 가 따로 저장한다 */
export interface AppSettings {
  /** 스캔이 끝나면 효과음 재생 */
  scanSound: boolean
  /** 이미지 합치기가 끝나면 효과음 재생 */
  stitchSound: boolean
  /** 합친 뒤 자동으로 수평보정 */
  autoDeskew: boolean
  /** 스캐너의 흰 여백 제외하고 합성 */
  removeBg: boolean
}

const KEY = 'scan-stitch.settings'
const DEFAULTS: AppSettings = { scanSound: true, stitchSound: true, autoDeskew: false, removeBg: true }

export function saveSettings(s: AppSettings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s))
  } catch {
    /* 저장 실패는 무시 */
  }
}

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw === null) {
      // 예전에는 스캐너 설정의 "효과음" 하나로 스캔과 합치기를 함께 켜고 껐다. 꺼 두었던 사용자의 선택을 이어받는다
      const sound = JSON.parse(localStorage.getItem('scan-stitch.scan') || '{}').sound !== false
      const s = { ...DEFAULTS, scanSound: sound, stitchSound: sound }
      saveSettings(s)
      return s
    }
    const v = JSON.parse(raw)
    const pick = (k: keyof AppSettings) => (typeof v[k] === 'boolean' ? v[k] : DEFAULTS[k])
    return {
      scanSound: pick('scanSound'),
      stitchSound: pick('stitchSound'),
      autoDeskew: pick('autoDeskew'),
      removeBg: pick('removeBg'),
    }
  } catch {
    return DEFAULTS
  }
}
