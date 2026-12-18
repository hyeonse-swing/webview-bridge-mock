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

test('Playwright E2E verifies concurrent out-of-order calls, rejection/timeout error recovery, and rule reset', async () => {
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Concurrent Bridge Recovery</title></head>
<body>
  <main><h1>Concurrent WebView Bridge</h1></main>
  <script type="module">
    const order = [];
    const pending = new Map();
    window.addEventListener('native:jobResult', (ev) => {
      order.push(ev.detail.job);
      const resolve = pending.get(ev.detail.job);
      if (resolve) {
        pending.delete(ev.detail.job);
        resolve(ev.detail);
      }
    });

    window.__runJob = (channel, job, timeoutMs = 400) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(job);
        reject(new Error('TIMEOUT:' + job));
      }, timeoutMs);
      pending.set(job, (detail) => {
        clearTimeout(timer);
        resolve(detail);
      });
      try {
        window.webkit.messageHandlers[channel].postMessage({ job });
      } catch (err) {
        clearTimeout(timer);
        pending.delete(job);
        reject(err);
      }
    });
    window.__getOrder = () => order.slice();
  </script>
</body>
</html>`;

  const server = http.createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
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
      androidNamespace: 'CustomAndroidBridge',
      rules: [
        {
          id: 'slow-job',
          adapter: 'ios-webkit',
          channel: 'runSlowJob',
          delayMs: 90,
          reply: { mode: 'customEvent', eventName: 'native:jobResult', payload: { job: 'slow', ok: true } },
        },
        {
          id: 'fast-job',
          adapter: 'ios-webkit',
          channel: 'runFastJob',
          delayMs: 15,
          reply: { mode: 'customEvent', eventName: 'native:jobResult', payload: { job: 'fast', ok: true } },
        },
        {
          id: 'reject-job',
          adapter: 'ios-webkit',
          channel: 'unstableJob',
          throwError: 'NATIVE_HANDLER_REJECTED',
        },
        {
          id: 'stalled-job',
          adapter: 'ios-webkit',
          channel: 'stalledJob',
        },
      ],
    });

    await page.goto(`http://127.0.0.1:${port}/`);

    // 1. Concurrent out-of-order resolution (fast resolves before slow)
    const [slow, fast] = await page.evaluate(() =>
      Promise.all([
        window.__runJob('runSlowJob', 'slow'),
        window.__runJob('runFastJob', 'fast'),
      ]),
    );
    assert.equal(slow.ok, true);
    assert.equal(fast.ok, true);
    const order = await page.evaluate(() => window.__getOrder());
    assert.deepEqual(order, ['fast', 'slow']);

    // 2. Handler rejection and client timeout errors
    const errorOutcomes = await page.evaluate(async () => {
      const results = [];
      try {
        await window.__runJob('unstableJob', 'unstable');
      } catch (err) {
        results.push(err.message);
      }
      try {
        await window.__runJob('stalledJob', 'stalled', 50);
      } catch (err) {
        results.push(err.message);
      }
      return results;
    });
    assert.deepEqual(errorOutcomes, ['NATIVE_HANDLER_REJECTED', 'TIMEOUT:stalled']);

    // 3. Override rules and confirm subsequent call recovers cleanly
    await bridge.setScenario([
      {
        id: 'unstable-recovered',
        adapter: 'ios-webkit',
        channel: 'unstableJob',
        delayMs: 10,
        reply: { mode: 'customEvent', eventName: 'native:jobResult', payload: { job: 'recovered', ok: true } },
      },
      {
        id: 'custom-android-sync',
        adapter: 'android-interface',
        channel: 'getSession',
        returnValue: 'sess_recovered_1',
      },
    ]);

    const recovered = await page.evaluate(() => window.__runJob('unstableJob', 'recovered'));
    assert.equal(recovered.ok, true);
    const androidSession = await page.evaluate(() => window.CustomAndroidBridge.getSession());
    assert.equal(androidSession, 'sess_recovered_1');

    const timelineBeforeClear = await bridge.getTimeline();
    assert.ok(timelineBeforeClear.some(e => e.status === 'error' && e.error === 'NATIVE_HANDLER_REJECTED'));
    assert.ok(timelineBeforeClear.some(e => e.channel === 'getSession' && e.status === 'ok'));

    // 4. Reset rules & timeline
    await bridge.setScenario([]);
    await bridge.clearTimeline();
    assert.deepEqual(await bridge.getTimeline(), []);
    assert.equal(await page.evaluate(() => window.CustomAndroidBridge.getSession()), undefined);
  } finally {
    await browser.close();
    server.close();
  }
});

test('Inspector works safely with Shadow DOM, dynamic DOM updates, custom overrides, teardown, and 0 axe-core violations', async () => {
  const server = http.createServer(async (req, res) => {
    const urlPath = req.url ?? '/';
    if (urlPath === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Shadow DOM + Inspector Resilience</title>
  <style>
    body { margin: 0; padding: 20px; font-family: sans-serif; background: #ffffff; color: #111111; }
    @media (prefers-color-scheme: dark) {
      body { background: #111110; color: #f4f3ef; }
    }
  </style>
</head>
<body>
  <script>
    // Track global document keydown listener registrations before inspector mounts
    const activeKeydownListeners = new Set();
    const origAdd = Document.prototype.addEventListener;
    const origRemove = Document.prototype.removeEventListener;
    Document.prototype.addEventListener = function(type, listener, options) {
      if (this === document && type === 'keydown') activeKeydownListeners.add(listener);
      return origAdd.call(this, type, listener, options);
    };
    Document.prototype.removeEventListener = function(type, listener, options) {
      if (this === document && type === 'keydown') activeKeydownListeners.delete(listener);
      return origRemove.call(this, type, listener, options);
    };
    window.__getKeydownListenerCount = () => activeKeydownListeners.size;
  </script>
  <main>
    <h1>Shadow WebView Host</h1>
    <shadow-bridge-widget id="widget"></shadow-bridge-widget>
    <closed-shadow-badge id="closed-badge"></closed-shadow-badge>
    <section id="dynamic-feed" aria-label="Dynamic order updates"></section>
  </main>
  <script type="module">
    import { createBridgeMock } from '/dist/esm/index.js';
    import { mountBridgeInspector } from '/dist/esm/inspector/index.js';

    class ShadowBridgeWidget extends HTMLElement {
      constructor() {
        super();
        const shadow = this.attachShadow({ mode: 'open' });
        shadow.innerHTML = \`
          <style>
            .card { padding: 12px; border: 1px solid #555; border-radius: 8px; }
            button { padding: 6px 12px; font-size: 14px; }
          </style>
          <div class="card">
            <h2>Shadow Checkout</h2>
            <button id="shadow-pay" type="button">Shadow Pay</button>
            <button id="shadow-fail" type="button">Trigger Error</button>
            <p id="shadow-status" role="status">ready</p>
          </div>
        \`;
        this._status = shadow.getElementById('shadow-status');
        shadow.getElementById('shadow-pay').addEventListener('click', () => {
          window.webkit.messageHandlers.customCheckout.postMessage({ source: 'shadow-dom', amount: 8900 });
        });
        shadow.getElementById('shadow-fail').addEventListener('click', () => {
          try {
            window.CustomAppBridge.failingSync('bad-input');
          } catch (err) {
            this._status.textContent = 'caught:' + err.message;
          }
        });
      }
      setStatus(text) {
        this._status.textContent = text;
      }
    }
    customElements.define('shadow-bridge-widget', ShadowBridgeWidget);

    class ClosedShadowBadge extends HTMLElement {
      constructor() {
        super();
        const shadow = this.attachShadow({ mode: 'closed' });
        const span = document.createElement('p');
        span.textContent = 'Closed Shadow Widget Active';
        shadow.appendChild(span);
      }
    }
    customElements.define('closed-shadow-badge', ClosedShadowBadge);

    const mock = createBridgeMock({
      androidNamespace: 'CustomAppBridge',
      iosHandlers: ['customCheckout'],
      androidMethods: ['failingSync'],
      rules: [
        {
          id: 'custom-checkout',
          adapter: 'ios-webkit',
          channel: 'customCheckout',
          delayMs: 10,
          reply: { mode: 'customEvent', eventName: 'native:customCheckoutDone', payload: { receipt: 'rcpt_shadow_1' } },
        },
        {
          id: 'failing-sync',
          adapter: 'android-interface',
          channel: 'failingSync',
          throwError: 'CUSTOM_BRIDGE_FAIL',
        },
      ],
    });

    const widget = document.getElementById('widget');
    const feed = document.getElementById('dynamic-feed');
    window.addEventListener('native:customCheckoutDone', (ev) => {
      widget.setStatus('paid:' + ev.detail.receipt);
      const item = document.createElement('p');
      item.className = 'dynamic-entry';
      item.textContent = 'Order confirmed: ' + ev.detail.receipt;
      feed.appendChild(item);
    });

    // Mount twice on default host to prove no duplicate roots or leaked listeners
    const firstInspector = mountBridgeInspector(mock, { initiallyOpen: true });
    const activeInspector = mountBridgeInspector(mock, { initiallyOpen: true });

    window.__bridgeMock = mock;
    window.__firstInspector = firstInspector;
    window.__inspector = activeInspector;
    window.__remountInspector = () => {
      window.__inspector = mountBridgeInspector(mock, { initiallyOpen: false });
    };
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

    // 1. Verify double mount did NOT create duplicate roots or leak keydown listeners
    const initialCounts = await page.evaluate(() => ({
      roots: document.querySelectorAll('.wbm-root').length,
      keydownListeners: window.__getKeydownListenerCount(),
    }));
    assert.deepEqual(initialCounts, { roots: 1, keydownListeners: 1 });

    // 2. Trigger Shadow DOM buttons (custom channel + error entry + dynamic DOM update)
    await page.locator('#shadow-pay').click();
    await page.waitForFunction(() => document.querySelectorAll('.dynamic-entry').length === 1);
    await page.locator('#shadow-fail').click();
    await page.waitForFunction(() => document.querySelectorAll('.wbm-badge--error').length === 1);

    // Override failingSync rule and verify live recovery
    const overrideResult = await page.evaluate(() => {
      window.__bridgeMock.addRule({
        id: 'failing-sync',
        adapter: 'android-interface',
        channel: 'failingSync',
        returnValue: 'override-ok',
      });
      return window.CustomAppBridge.failingSync('fixed');
    });
    assert.equal(overrideResult, 'override-ok');
    await page.waitForFunction(() => document.querySelectorAll('.wbm-item').length >= 4);

    // 3. axe-core WCAG 2.0 A/AA in light mode and dark mode (0 violations)
    const axeSource = await readFile(path.join(repoRoot, 'node_modules', 'axe-core', 'axe.min.js'), 'utf8');
    await page.addScriptTag({ content: axeSource });

    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme });
      const audit = await page.evaluate(async () =>
        window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa'] }),
      );
      assert.equal(
        audit.violations.length,
        0,
        `axe-core (${colorScheme}) violations: ${JSON.stringify(audit.violations.map(v => ({ id: v.id, impact: v.impact, nodes: v.nodes.length })), null, 2)}`,
      );
    }

    // 4. Calling unmount on the replaced first handle must NOT affect the active inspector
    const afterFirstUnmount = await page.evaluate(() => {
      window.__firstInspector.unmount();
      return {
        roots: document.querySelectorAll('.wbm-root').length,
        keydownListeners: window.__getKeydownListenerCount(),
      };
    });
    assert.deepEqual(afterFirstUnmount, { roots: 1, keydownListeners: 1 });

    // 5. Full teardown (inspector unmount + mock reset/destroy) leaves 0 roots, 0 styles, 0 keydown listeners, restored globals
    const afterTeardown = await page.evaluate(() => {
      window.__inspector.unmount();
      window.__inspector.unmount(); // idempotent
      window.__bridgeMock.clearRules();
      window.__bridgeMock.destroy();
      return {
        roots: document.querySelectorAll('.wbm-root').length,
        styleTag: document.getElementById('wbm-inspector-styles'),
        keydownListeners: window.__getKeydownListenerCount(),
        hasWebkit: 'webkit' in window,
        hasCustomBridge: 'CustomAppBridge' in window,
        hasRn: 'ReactNativeWebView' in window,
      };
    });
    assert.deepEqual(afterTeardown, {
      roots: 0,
      styleTag: null,
      keydownListeners: 0,
      hasWebkit: false,
      hasCustomBridge: false,
      hasRn: false,
    });

    // 6. Remounting after teardown mounts cleanly with 1 root and 1 listener, then unmounts cleanly
    const remountCycle = await page.evaluate(() => {
      window.__remountInspector();
      const mounted = {
        roots: document.querySelectorAll('.wbm-root').length,
        hasStyle: Boolean(document.getElementById('wbm-inspector-styles')),
        keydownListeners: window.__getKeydownListenerCount(),
      };
      window.__inspector.unmount();
      const unmounted = {
        roots: document.querySelectorAll('.wbm-root').length,
        hasStyle: Boolean(document.getElementById('wbm-inspector-styles')),
        keydownListeners: window.__getKeydownListenerCount(),
      };
      return { mounted, unmounted };
    });
    assert.deepEqual(remountCycle, {
      mounted: { roots: 1, hasStyle: true, keydownListeners: 1 },
      unmounted: { roots: 0, hasStyle: false, keydownListeners: 0 },
    });
  } finally {
    await browser.close();
    server.close();
  }
});
