import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit } from 'playwright';
import { installPlaywrightBridge } from '../dist/esm/playwright/index.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const axeSourcePromise = readFile(path.join(repoRoot, 'node_modules', 'axe-core', 'axe.min.js'), 'utf8');

const BRIDGE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Cross-Engine WebView Bridge E2E</title>
  <style>
    body {
      margin: 0;
      font-family: sans-serif;
      padding-top: var(--safe-area-inset-top, env(safe-area-inset-top, 0px));
      padding-bottom: var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px));
    }
  </style>
</head>
<body>
  <main>
    <h1>Cross-Engine WebView Checkout</h1>
    <button id="ios-pay" type="button">iOS Pay</button>
    <button id="rn-ping" type="button">RN Ping</button>
    <p id="status" role="status">idle</p>
  </main>
  <script type="module">
    const status = document.getElementById('status');
    const winMessages = [];
    const docMessages = [];

    window.addEventListener('native:paymentResult', (e) => {
      status.textContent = 'payment:' + e.detail.status + ':' + e.detail.receiptId;
    });
    window.addEventListener('message', (e) => {
      if (e.data && e.data.type === 'RN_PONG') {
        winMessages.push({ data: e.data, bubbles: e.bubbles });
      }
    });
    document.addEventListener('message', (e) => {
      if (e.data && e.data.type === 'RN_PONG') {
        docMessages.push({ data: e.data, bubbles: e.bubbles });
      }
    });

    document.getElementById('ios-pay').addEventListener('click', () => {
      window.webkit.messageHandlers.requestPayment.postMessage({ orderId: 'ORD-CROSS-1', amount: 25000 });
    });
    document.getElementById('rn-ping').addEventListener('click', () => {
      window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'RN_PING', seq: 1 }));
    });

    window.__getRnMessages = () => ({ winMessages: winMessages.slice(), docMessages: docMessages.slice() });
    window.__runBurst = (count) => {
      for (let i = 1; i <= count; i += 1) {
        window.AndroidInterface.burstMetric({ idx: i });
      }
    };
  </script>
</body>
</html>`;

const INSPECTOR_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Cross-Engine Inspector A11y</title>
  <style>
    body {
      margin: 0;
      padding: 20px;
      font-family: sans-serif;
      background: #ffffff;
      color: #111111;
    }
    @media (prefers-color-scheme: dark) {
      body {
        background: #111110;
        color: #f4f3ef;
      }
    }
  </style>
</head>
<body>
  <main>
    <h1>Cross-Engine Inspector Host</h1>
    <button id="trigger-pay" type="button">Trigger Payment</button>
    <p id="pay-status" role="status">ready</p>
  </main>
  <script type="module">
    import { createBridgeMock, parseTimelineJson } from '/dist/esm/index.js';
    import { mountBridgeInspector } from '/dist/esm/inspector/index.js';

    const mock = createBridgeMock({
      scenario: 'payment-success',
      safeArea: 'iphone-dynamic-island',
      maxTimelineEntries: 250,
    });
    const inspector = mountBridgeInspector(mock, { initiallyOpen: true });

    window.addEventListener('native:paymentResult', (e) => {
      document.getElementById('pay-status').textContent = 'result:' + e.detail.status;
    });
    document.getElementById('trigger-pay').addEventListener('click', () => {
      window.webkit.messageHandlers.requestPayment.postMessage({ amount: 12000 });
    });

    window.__mock = mock;
    window.__inspector = inspector;
    window.__parseTimelineJson = parseTimelineJson;
  </script>
</body>
</html>`;

async function startTestServer() {
  const server = http.createServer(async (req, res) => {
    const urlPath = req.url ?? '/';
    if (urlPath === '/bridge') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(BRIDGE_HTML);
      return;
    }
    if (urlPath === '/inspector') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(INSPECTOR_HTML);
      return;
    }
    if (urlPath.startsWith('/dist/')) {
      const file = path.join(repoRoot, urlPath);
      const content = await readFile(file, 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
      res.end(content);
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise(resolve => server.close(resolve)),
  };
}

const ENGINES = [
  ['chromium', chromium],
  ['webkit', webkit],
  ['firefox', firefox],
];

for (const [engineName, browserType] of ENGINES) {
  test(`[${engineName}] installPlaywrightBridge verifies ios-webkit, android-interface, rn-webview dual-target parity, safeArea, and 1,200-call burst`, async () => {
    const server = await startTestServer();
    const browser = await browserType.launch();

    try {
      const page = await browser.newPage();
      const bridge = await installPlaywrightBridge(page, {
        scenario: 'payment-success',
        safeArea: 'iphone-dynamic-island',
        maxTimelineEntries: 300,
        rules: [
          {
            id: 'android-token',
            adapter: 'android-interface',
            channel: 'getDeviceToken',
            returnValue: `tok_${engineName}_ok`,
          },
          {
            id: 'rn-ping-pong',
            adapter: 'rn-webview',
            channel: 'RN_PING',
            reply: {
              mode: 'postMessage',
              payload: { type: 'RN_PONG', engine: engineName },
            },
          },
        ],
      });

      await page.goto(`${server.baseUrl}/bridge`);

      // 1. Safe Area CSS custom properties & computed padding
      const safeAreaCss = await page.evaluate(() => {
        const rootStyle = getComputedStyle(document.documentElement);
        const bodyStyle = getComputedStyle(document.body);
        return {
          topVar: rootStyle.getPropertyValue('--safe-area-inset-top').trim(),
          bottomVar: rootStyle.getPropertyValue('--safe-area-inset-bottom').trim(),
          wbmTopVar: rootStyle.getPropertyValue('--wbm-safe-area-top').trim(),
          paddingTop: bodyStyle.paddingTop,
          paddingBottom: bodyStyle.paddingBottom,
        };
      });
      assert.deepEqual(safeAreaCss, {
        topVar: '59px',
        bottomVar: '34px',
        wbmTopVar: '59px',
        paddingTop: '59px',
        paddingBottom: '34px',
      });

      // 2. iOS WKWebView requestPayment roundtrip
      await page.click('#ios-pay');
      const payCall = await bridge.expectCall('requestPayment', { adapter: 'ios-webkit' });
      assert.equal(payCall.payload.orderId, 'ORD-CROSS-1');
      await page.waitForFunction(
        () => document.getElementById('status')?.textContent === 'payment:succeeded:rcpt_mock_001',
      );

      // 3. Android JavascriptInterface synchronous return
      const deviceToken = await page.evaluate(() => window.AndroidInterface.getDeviceToken('checkout'));
      assert.equal(deviceToken, `tok_${engineName}_ok`);

      // 4. React Native WebView dual-target postMessage parity (window once + document once, no double-fire)
      await page.click('#rn-ping');
      await bridge.expectCall('RN_PING', { adapter: 'rn-webview' });
      await page.waitForFunction(() => {
        const res = window.__getRnMessages();
        return res.winMessages.length === 1 && res.docMessages.length === 1;
      });
      // Give an extra tick to guarantee no duplicate delivery
      await page.waitForTimeout(30);
      const rnMessages = await page.evaluate(() => window.__getRnMessages());
      assert.equal(rnMessages.winMessages.length, 1);
      assert.equal(rnMessages.docMessages.length, 1);
      assert.deepEqual(rnMessages.winMessages[0].data, { type: 'RN_PONG', engine: engineName });
      assert.deepEqual(rnMessages.docMessages[0].data, { type: 'RN_PONG', engine: engineName });
      assert.equal(rnMessages.docMessages[0].bubbles, false);

      // 5. High-volume 1,200-call burst verifying ring-buffer cap (maxTimelineEntries: 300)
      await bridge.clearTimeline();
      await page.evaluate(() => window.__runBurst(1200));

      const burstTimeline = await bridge.getTimeline();
      const burstStats = await bridge.getTimelineStats();
      assert.equal(burstTimeline.length, 300);
      assert.equal(burstTimeline[0].payload.idx, 901);
      assert.equal(burstTimeline[299].payload.idx, 1200);
      assert.deepEqual(burstStats, {
        maxEntries: 300,
        retainedCount: 300,
        totalRecorded: 1200,
        evictedCount: 900,
      });
    } finally {
      await browser.close();
      await server.close();
    }
  });

  test(`[${engineName}] mountBridgeInspector UI interaction and axe-core WCAG 2.0 A/AA pass with 0 violations`, async () => {
    const server = await startTestServer();
    const browser = await browserType.launch();

    try {
      const page = await browser.newPage();
      await page.goto(`${server.baseUrl}/inspector`);
      await page.waitForSelector('.wbm-panel');

      // 1. Trigger bridge call & verify live inspector item rendering
      await page.click('#trigger-pay');
      await page.waitForFunction(() => document.getElementById('pay-status')?.textContent === 'result:succeeded');
      await page.waitForFunction(() => document.querySelectorAll('.wbm-item').length >= 2);

      // 2. Switch scenario & safe area via Inspector UI controls
      const selects = page.locator('.wbm-select');
      await selects.nth(0).selectOption('payment-cancelled');
      await page.click('#trigger-pay');
      await page.waitForFunction(() => document.getElementById('pay-status')?.textContent === 'result:cancelled');

      await selects.nth(1).selectOption('android-gesture');
      const bottomInset = await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--safe-area-inset-bottom').trim(),
      );
      assert.equal(bottomInset, '16px');

      // 3. Verify timeline JSON export & parseTimelineJson roundtrip in browser
      const roundtripOk = await page.evaluate(() => {
        const json = window.__mock.exportTimelineJson();
        const parsed = window.__parseTimelineJson(json);
        return (
          parsed.schemaVersion === 'webview-bridge-mock/timeline-1' &&
          parsed.entries.length === window.__mock.getTimeline().length &&
          parsed.maxTimelineEntries === 250 &&
          parsed.evictedCount === 0
        );
      });
      assert.equal(roundtripOk, true);

      // 4. axe-core WCAG 2.0 A/AA audit in light and dark color schemes (0 violations)
      const axeSource = await axeSourcePromise;
      await page.addScriptTag({ content: axeSource });
      for (const colorScheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme });
        const audit = await page.evaluate(async () =>
          window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa'] }),
        );
        assert.equal(
          audit.violations.length,
          0,
          `[${engineName}/${colorScheme}] axe-core violations: ${JSON.stringify(
            audit.violations.map(v => ({ id: v.id, impact: v.impact, nodes: v.nodes.length })),
            null,
            2,
          )}`,
        );
      }

      // 5. Escape closes panel, FAB re-opens, Clear timeline works, teardown cleans up DOM
      await page.keyboard.press('Escape');
      assert.equal(await page.evaluate(() => document.querySelector('.wbm-panel')?.hidden), true);
      await page.click('.wbm-fab');
      assert.equal(await page.evaluate(() => document.querySelector('.wbm-panel')?.hidden), false);
      await page.getByRole('button', { name: 'Clear timeline' }).click();
      await page.waitForFunction(() => document.querySelectorAll('.wbm-item').length === 0);

      const cleaned = await page.evaluate(() => {
        window.__inspector.unmount();
        window.__mock.destroy();
        return document.querySelectorAll('.wbm-root').length;
      });
      assert.equal(cleaned, 0);
    } finally {
      await browser.close();
      await server.close();
    }
  });
}
