import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { installPlaywrightBridge } from '../dist/esm/playwright/index.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const DEMO_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Synthetic WebView Checkout</title>
  <style>
    body { font-family: sans-serif; padding-top: var(--safe-area-inset-top, 0px); padding-bottom: var(--safe-area-inset-bottom, 0px); }
  </style>
</head>
<body>
  <main>
    <h1>Checkout WebView</h1>
    <button id="pay-btn" type="button">Pay 15,000 KRW</button>
    <button id="auth-btn" type="button">Verify Identity</button>
    <p id="status" role="status">idle</p>
  </main>
  <script type="module">
    const status = document.getElementById('status');
    window.addEventListener('native:paymentResult', (e) => {
      status.textContent = 'payment:' + e.detail.status;
    });
    window.addEventListener('native:authResult', (e) => {
      status.textContent = 'auth:' + e.detail.code;
    });
    document.getElementById('pay-btn').addEventListener('click', () => {
      window.webkit.messageHandlers.requestPayment.postMessage({ orderId: 'ORD-99', amount: 15000 });
    });
    document.getElementById('auth-btn').addEventListener('click', () => {
      window.AndroidInterface.requestAuth(JSON.stringify({ purpose: 'checkout' }));
    });
  </script>
</body>
</html>`;

test('Playwright helper verifies payment success, payment cancel, auth timeout, and Safe Area insets', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(DEMO_HTML);
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const browser = await chromium.launch();

  try {
    const page = await browser.newPage();
    const bridge = await installPlaywrightBridge(page, {
      scenario: 'payment-success',
      safeArea: 'iphone-notch',
    });

    await page.goto(`http://127.0.0.1:${port}/`);

    // 1. Safe Area inset applied
    const topInset = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--safe-area-inset-top').trim(),
    );
    assert.equal(topInset, '47px');

    // 2. Payment succeeded via iOS WKWebView
    await page.click('#pay-btn');
    const payCall = await bridge.expectCall('requestPayment', { adapter: 'ios-webkit' });
    assert.equal(payCall.payload.orderId, 'ORD-99');
    await page.waitForFunction(() => document.getElementById('status')?.textContent === 'payment:succeeded');

    // 3. Switch to payment-cancelled without reload
    await bridge.setScenario('payment-cancelled');
    await page.click('#pay-btn');
    await page.waitForFunction(() => document.getElementById('status')?.textContent === 'payment:cancelled');

    // 4. Switch to auth-timeout via Android JavascriptInterface
    await bridge.setScenario('auth-timeout');
    await page.click('#auth-btn');
    await bridge.expectCall('requestAuth', { adapter: 'android-interface' });
    await page.waitForFunction(() => document.getElementById('status')?.textContent === 'auth:AUTH_TIMEOUT');

    // 5. Toggle Safe Area to none
    await bridge.setSafeArea('none');
    const resetInset = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--safe-area-inset-top').trim(),
    );
    assert.equal(resetInset, '0px');
  } finally {
    await browser.close();
    server.close();
  }
});

test('Floating Dev Inspector renders live timeline and passes axe-core WCAG 2.0 A/AA with 0 violations', async () => {
  const server = http.createServer(async (req, res) => {
    const urlPath = req.url ?? '/';
    if (urlPath === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Inspector A11y Test</title></head>
<body>
  <main><h1>WebView App</h1><button id="send" type="button">Send</button></main>
  <script type="module">
    import { createBridgeMock } from '/dist/esm/index.js';
    import { mountBridgeInspector } from '/dist/esm/inspector/index.js';
    const mock = createBridgeMock({ scenario: 'payment-success' });
    window.__inspector = mountBridgeInspector(mock, { initiallyOpen: true });
    document.getElementById('send').addEventListener('click', () => {
      window.webkit.messageHandlers.requestPayment.postMessage({ amount: 5000 });
    });
  </script>
</body>
</html>`);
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
  const browser = await chromium.launch();

  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForSelector('.wbm-panel');
    await page.click('#send');
    await page.waitForFunction(() => document.querySelectorAll('.wbm-item').length >= 2);

    const axeSource = await readFile(path.join(repoRoot, 'node_modules', 'axe-core', 'axe.min.js'), 'utf8');
    await page.addScriptTag({ content: axeSource });
    const audit = await page.evaluate(async () =>
      window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa'] }),
    );
    assert.equal(
      audit.violations.length,
      0,
      `axe-core violations: ${JSON.stringify(audit.violations.map(v => ({ id: v.id, impact: v.impact, nodes: v.nodes.length })), null, 2)}`,
    );

    // Escape closes panel
    await page.keyboard.press('Escape');
    const isHidden = await page.evaluate(() => document.querySelector('.wbm-panel')?.hidden);
    assert.equal(isHidden, true);
  } finally {
    await browser.close();
    server.close();
  }
});
