# @ihyeon/webview-bridge-mock

Zero-dependency WebView native bridge mocking, scenario simulation, timeline recording, Safe Area inset simulation, Playwright E2E helpers, and an accessible floating Dev Inspector.

> 한국어 문서는 [README.ko.md](https://github.com/hyeonse-swing/webview-bridge-mock/blob/main/README.ko.md)를 참고하세요.

## Why `@ihyeon/webview-bridge-mock`?

- **Test native-dependent WebView edge cases without a mobile build:** Simulate payment success/cancel, identity verification timeouts, denied permissions, deeplink returns, and iPhone/Android Safe Area insets in desktop browsers and CI in milliseconds.
- **Zero runtime dependencies (`~4.1 KB gzip` core):** Works across React, Next.js, Vue, Svelte, Vite, Playwright, Vitest, and Node tests with dual ESM + CommonJS + `.d.ts`.
- **Three native bridge adapters built in:**
  - `ios-webkit` (`window.webkit.messageHandlers[name].postMessage`)
  - `android-interface` (`window[namespace][method](...args)`)
  - `rn-webview` (`window.ReactNativeWebView.postMessage`)
- **Clean teardown:** `destroy()` and failed initialization restore the original `window` descriptors and Safe Area CSS custom properties. An invalid scenario switch preserves the active rules.

## Three Focused Subpaths

| Subpath | Runtime Deps | Purpose |
|---|---:|---|
| `@ihyeon/webview-bridge-mock` | 0 | Core `createBridgeMock`, scenario rules, Safe Area CSS vars, `webview-bridge-mock/timeline-1` JSON export |
| `@ihyeon/webview-bridge-mock/playwright` | 0 | `installPlaywrightBridge(page, options)` via `page.addInitScript` + `expectCall`, `setScenario`, `setSafeArea`, `reply` |
| `@ihyeon/webview-bridge-mock/inspector` | 0 | `mountBridgeInspector(mock)` — WCAG 2.0 A/AA floating Dev Inspector with live timeline, scenario & Safe Area switchers, and JSON export |

## Quick Start

### 1) Local browser / dev preview

```ts
import { createBridgeMock } from '@ihyeon/webview-bridge-mock';
import { mountBridgeInspector } from '@ihyeon/webview-bridge-mock/inspector';

const mock = createBridgeMock({
  scenario: 'payment-success',
  safeArea: 'iphone-notch',
});
const inspector = mountBridgeInspector(mock);

// Clean up when unmounting
inspector.unmount();
mock.destroy();
```

### 2) Playwright E2E

```ts
import { installPlaywrightBridge } from '@ihyeon/webview-bridge-mock/playwright';

const bridge = await installPlaywrightBridge(page, {
  scenario: 'payment-success',
  safeArea: 'iphone-notch',
});
await page.goto('http://127.0.0.1:4173/checkout');
await page.click('#pay-btn');

const call = await bridge.expectCall('requestPayment', { adapter: 'ios-webkit' });
await bridge.setScenario('payment-cancelled');
```

## Requirements & Compatibility

- **Runtime Dependencies:** `0`
- **Node.js (Playwright / tests):** `^22.13.0 || ^24.0.0 || >=26.0.0`
- **Module Formats:** Dual ESM (`import`) and CommonJS (`require`) + full `.d.ts` declarations for `.`, `./playwright`, and `./inspector`

## License

MIT © Hyeonse Im

## Privacy and retention

Use synthetic payloads. The inspector and timeline exports omit payloads and error bodies. Keep scenario and channel labels generic. Local assertions and the Playwright helper can still inspect the original in-memory timeline. Call clearTimeline() after each test. Calling destroy() on the browser mock also clears its timeline. Delete traces and screenshots separately.
