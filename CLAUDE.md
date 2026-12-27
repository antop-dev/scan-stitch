# CLAUDE.md

이 파일은 Claude Code(claude.ai/code)가 이 저장소에서 작업할 때 참고하는 안내서입니다.

## 개요

여러 번 나눠 스캔한 이미지에서 겹치는 영역을 찾아 하나로 합치는 Windows용 Electron 앱입니다(앱 이름 "스캔 이미지 합치기", 패키지 이름 `scan-stitcher`). 이미지 쌍은 평행 이동으로 맞추고, 이후 작은 회전/배율/기울임을 어핀으로 보정합니다. UI 문구와 README는 한국어입니다. 사용법과 알고리즘 설명은 README.md에 있습니다.

## 명령

```powershell
npm install
npm start              # UI와 TWAIN 도우미를 빌드(prestart)한 뒤 electron . 실행
npm run build:ui       # vite build: ui/ -> renderer/
npm run build:native   # native/TwainHelper.cs -> native/twain-helper.exe (.NET Framework 4 의 csc.exe 필요)
npm run typecheck      # tsc --noEmit (UI TypeScript 만)
npm test               # node --test "test/*.test.js" (알고리즘 테스트, Electron 불필요)
node --test --test-name-pattern="<이름>" test/stitch.test.js   # 테스트 하나만 실행
npm run selftest -- <출력폴더> <이미지...>   # electron scripts/selftest.js: 실제 앱을 처음부터 끝까지 구동
npm run dist           # electron-builder 포터블 .exe 를 dist/ 에 생성
```

`SELFTEST_REFERENCE` 환경 변수에 이미지를 주면 selftest가 색보정의 기준 이미지로 씁니다. `selftest`의 기본 입력(`1.1.jpg`, `1.2.jpg`)은 저장소에 없으므로 이미지를 직접 지정해야 합니다. 린터는 설정되어 있지 않습니다.

## 구조

레이어가 분리되어 있습니다. Electron과 알고리즘 쪽은 순수 JS이고, TypeScript는 UI에만 씁니다.

- **`src/stitch-core.js`**: 합성 알고리즘 전체(그레이스케일 축소 + 고역 통과, 이미지 쌍별 FFT 기반 마스크 NCC, 원본 해상도의 픽셀 단위 정밀 정렬, 모든 이미지를 배치하는 최대 신장 트리, 페더 블렌딩). 의존성이 없는 UMD 형태의 모듈로, `test/stitch.test.js`에서는 `require`로, 워커에서는 `importScripts`로 불러오며 `self.Stitch`를 노출합니다. 양쪽에서 모두 동작하도록 Node/DOM API를 쓰지 마세요.
- **`src/worker.js`**: UI 스레드 밖에서 `Stitch.stitch`를 실행하는 Web Worker 래퍼. `progress` / `done` / `error` / `log` 메시지를 보냅니다(결과 픽셀 버퍼는 transfer). 렌더러가 `new Worker('../src/worker.js')`(`renderer/index.html` 기준 상대 경로)로 시작하므로, `src/**/*`는 electron-builder `files`에 포함되어 `renderer/`와 함께 배포되어야 합니다.
- **`src/deskew.js` / `src/deskew-worker.js`**: 결과 툴바의 [수평보정]. 글자 크기 덩어리의 투영 프로파일로 글줄 기울기(±15°)를 찾아(`estimateSkew`) 돌립니다(`rotate`). `stitch-core.js`와 같은 UMD 형태이며 그 유틸(`grayAndMask`, `sampleLanczos`)을 씁니다. `result-panel.tsx`가 워커를 직접 띄우고, 테스트는 `test/deskew.test.js`입니다.
- **`src/color-adjust.js`**: 결과 툴바의 [색보정] 곡선(빨강/초록/파랑 각각 기준점 5개, 0과 255는 고정). 채널별 256칸 변환표를 만드는 UMD 모듈로, 워커 없이 UI가 직접 import 합니다(타입은 `color-adjust.d.ts`, 고치면 `build:ui` 필요). `color-button.tsx`가 같은 표를 SVG 필터로 걸어 미리 보여주고, `result-panel.tsx`의 `applyColor`가 픽셀에 적용합니다. `matchCurves`는 기준 이미지와 위치를 맞춘 뒤(상관 0.85 미만이면 색 분포로 대신) 이상값에 강한 최소제곱으로 곡선을 찾습니다. 곡선 편집기는 `curve-editor.tsx`입니다. 필요한 곡선이 이미지마다 크게 달라 값을 저장하지 않습니다. `estimateCast`는 합치기(와 자동 수평보정)가 끝난 뒤 회색 계열 중간 톤의 치우침으로 뚜렷한 누런기를 찾고, `announceDone`이 토스트/상태 표시줄로 색보정을 권합니다(자동으로 고치지 않음). 테스트는 `test/color-adjust.test.js`입니다.
- **`main.js` / `preload.js`**: Electron 메인 프로세스와 컨텍스트 브리지(`window.scanApi`, 타입은 `ui/src/global.d.ts`). 창은 sandbox + contextIsolation 이고 nodeIntegration 이 꺼져 있으므로 파일, 클립보드, 스캐너 접근은 모두 IPC를 거칩니다: `open-images`, `read-clipboard-image`, `fetch-image`(둘은 색보정 기준 이미지용, `reference-image.js`), `choose-save-path`, `write-file`, `show-in-folder`, `copy-image`, `copy-text`, `save-text`, `list-scanners`, `scan-image`(진행률은 `scan-progress` 이벤트), `cancel-scan`, `get-memory`. `write-file`은 저장 대화상자에서 마지막으로 승인된 경로와 정확히 일치할 때만 씁니다. 저장 흐름을 바꿀 때 이 검사를 유지하세요.
- **`scanner.js` / `native/TwainHelper.cs`**: 메인 프로세스 전용 스캐너 제어. WIA는 PowerShell + COM으로, TWAIN은 32비트 도우미 `twain-helper.exe`로 처리합니다. 장치 id는 `wia:<장치ID>` 또는 `twain:<소스이름>`입니다. TWAIN 스캔은 드라이버의 진행 창을 끄고(`CAP_INDICATORS`), 도우미가 받은 줄 수로 계산한 `PROGRESS <0..100>`을 stdout으로 내보내 앱이 표시합니다(WIA는 진행률 없음). PowerShell에는 사용자 입력값을 환경 변수로만 넘깁니다(명령 주입 방지). 이 방식을 유지하세요.
- **`ui/`**: React 19 + Tailwind v4 + shadcn/ui(Radix) 소스. Vite가 **`renderer/`**로 빌드합니다(생성물이므로 직접 고치지 마세요). `@`는 `ui/src`의 별칭입니다. 엄격한 CSP에 맞춰 빌드합니다(인라인 스크립트 없음, `modulePreload: false`). shadcn 기본 컴포넌트는 `ui/src/components/ui/`에, 앱 컴포넌트는 `ui/src/components/`와 `ui/src/App.tsx`에 있습니다. `App.tsx`는 워커, 이미지 목록, 스캔, 로그 상태를, `result-panel.tsx`는 수평 보정/색 보정/자르기/크기 조절/내보내기를 담당합니다. `App.tsx`의 `setStatus`는 하단 상태 표시줄에만 쓰고, `notifyDone`은 오른쪽 위 토스트(`toaster.tsx`)로도 띄웁니다. 토스트는 복사, 되돌리기/다시 실행, 저장, 수평보정, 스캔, 합치기 완료에만 쓰고 자르기, 크기 조절, 색보정, 로그 복사/저장, 실패에는 쓰지 않습니다. 수평 보정 중에는 `busy-overlay.tsx`가 화면을 덮습니다. 상단 [열기](`App.tsx`의 `openForEdit`)는 파일 하나를 합성 없이 `ResultPanel.show`로 띄워 편집하게 합니다(`open-images` IPC에 `single`을 넘김). 상단 [설정] 창은 `settings-button.tsx`, 저장(localStorage)은 `lib/settings.ts`가 맡습니다. 자동 수평보정을 켜면 합치기 완료 알림(소리, 토스트)은 보정이 끝난 뒤에 나갑니다(`App.tsx`의 `announceDone`). `window.scanApp`은 `scripts/selftest.js`가 쓰는 자동화 진입점입니다.

`stitch-core.js`의 합성 파이프라인(`align` → `compose`): 쌍별 FFT/NCC 평행 이동 → MST 초기 배치 → `solveTranslations`(채택된 모든 쌍에 대한 가중 최소제곱) → `refineGeometry`(패치 NCC 측정, 이미지별 이동 후 어핀; 잔차가 줄어들 때만 채택) → `compose`(중심에 가장 가까운 이미지 우선, `SEAM_BAND` px 페더, `brightnessCorrections` 저주파 밝기 보정). 배치 정보에는 어핀 `m`(`a,b,c,d,tx,ty`: 이미지 px → 캔버스 px)이 있을 수 있고, 없으면 `x,y`가 정수 평행 이동입니다(픽셀 그대로 복사). 정수가 아니거나 어핀인 조각은 Lanczos-3(`sampleLanczos`)으로 다시 표본화합니다. 쌍선형은 실제 스캔의 디테일을 원본의 30~60%로 뭉갰으며, `resample:'bilinear'`는 비교 테스트용으로만 남아 있습니다. 옵션(모두 테스트에서 사용): `refine:false`는 전역 배치와 기하 보정 단계를 건너뛰고, 그 외 `matchBrightness:false`, `seamBand`, `whitenPaper:false`가 있습니다.

합성 로그: `Stitch.stitch(images, { onLog(level, text) })`가 이미지별 통계, 쌍별 매칭 결과, 합치지 못한 원인 분석을 내보냅니다(레벨 `info|ok|warn|error|detail|data`). 워커가 `{type:'log'}` 메시지로 전달하고, `App.tsx`가 모아서 `log-console.tsx`의 접이식 패널에 표시합니다(복사/저장은 `copy-text` / `save-text` IPC). 이미지에 `name` 필드를 주면 로그에서 알아보기 쉽습니다. 로그는 AI에 넣어 실패 원인을 분석하는 용도이므로 문구를 되도록 바꾸지 마세요.

`ui/`를 고치면 `npm run build:ui`를 실행해야 반영됩니다(start/selftest/dist 는 자동 실행). `src/`나 `main.js`는 빌드가 필요 없습니다. `native/TwainHelper.cs`를 고치면 `npm run build:native`가 필요합니다(역시 자동 실행).

## 참고

- 일치도 기준: 코어 기본값은 `STRICT_MIN_SCORE` = 0.5(처음 0.75에서 완화)입니다. UI 슬라이더(`App.tsx`, 0.30~0.90, localStorage에 저장)가 워커를 통해 `options.minScore`로 넘깁니다. `App.tsx`의 `DEFAULT_MIN_SCORE`를 코어 기본값과 같게 유지하세요.
- 출력 한계: 가로/세로 각 16384px 이하, 총 약 2.7e8 픽셀.
- `dist/`, `renderer/`, `node_modules/`, `native/twain-helper.exe`는 생성물이며 git에서 제외됩니다.
