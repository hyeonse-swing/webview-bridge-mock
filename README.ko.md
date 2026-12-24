# @ihyeon/webview-bridge-mock

네이티브 앱 빌드나 모바일 시뮬레이터 없이도 데스크톱 브라우저와 Playwright CI에서 iOS·Android·React Native 웹뷰 브리지를 모킹·기록·시뮬레이션하는 **0 런타임 의존성** 도구입니다.

> English documentation: [README.md](https://github.com/hyeonse-swing/webview-bridge-mock/blob/main/README.md)

## 핵심 특징

- **0 런타임 의존성 (`코어 ~4.1 KB gzip`):** React·Next.js·Vue·Vite·Playwright·Node 테스트 어디서나 가볍게 불러올 수 있으며 ESM + CommonJS + `.d.ts`를 모두 지원합니다.
- **3종 네이티브 브리지 어댑터 내장:**
  - `ios-webkit` (`window.webkit.messageHandlers[name].postMessage`)
  - `android-interface` (`window[namespace][method](...args)`)
  - `rn-webview` (`window.ReactNativeWebView.postMessage`)
- **시나리오 & Safe Area 시뮬레이터:** 결제 성공/취소, 본인인증 타임아웃, 권한 거부, 딥링크 복귀 프리셋과 iPhone 노치·Dynamic Island·Android 제스처 Safe Area CSS 변수(`--safe-area-inset-*`)를 즉시 전환합니다.
- **원상 복구:** `destroy()`를 호출하거나 초기화에 실패하면 원본 전역 객체 디스크립터와 Safe Area CSS 변수를 복원합니다. 잘못된 시나리오로 전환하면 기존 규칙을 유지합니다.
- **접근성 검증된 플로팅 인스펙터:** `@ihyeon/webview-bridge-mock/inspector`는 실시간 타임라인·프리셋 전환·JSON 내보내기를 제공하며 `axe-core` WCAG 2.0 A/AA 위반 0건을 검증했습니다.

## 3개 서브패스

- `@ihyeon/webview-bridge-mock`: 코어 브리지 모킹, 시나리오 규칙, 타임라인 내보내기(`webview-bridge-mock/timeline-1`)
- `@ihyeon/webview-bridge-mock/playwright`: `installPlaywrightBridge(page, options)` (`addInitScript` 자동 주입 + `expectCall` / `setScenario` / `setSafeArea` / `reply`)
- `@ihyeon/webview-bridge-mock/inspector`: 개발 환경용 플로팅 인스펙터 UI (`mountBridgeInspector`)

## 라이선스

MIT © Hyeonse Im

## 개인정보와 보관

합성 데이터를 사용하세요. 인스펙터와 내보낸 타임라인은 본문과 오류 원문을 제외합니다. 시나리오와 채널 이름에 개인 정보를 넣지 마세요. 로컬 검사와 Playwright 헬퍼는 메모리의 원문에 접근할 수 있습니다. 테스트 후 clearTimeline()을 호출하세요. 브라우저 목은 destroy()로도 기록이 지워집니다. 트레이스와 스크린샷은 별도로 삭제하세요.
