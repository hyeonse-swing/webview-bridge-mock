import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BUILT_IN_SCENARIOS,
  createBridgeMock,
  SAFE_AREA_PRESETS,
  TIMELINE_SCHEMA_VERSION,
} from '../dist/esm/index.js';

function createFakeEnv() {
  const listeners = new Map();
  const posted = [];
  const cssVars = new Map();

  const fakeWindow = {
    existingFlag: 'keep-me',
    dispatchEvent(event) {
      const list = listeners.get(event.type) ?? [];
      for (const fn of list) fn(event);
      return true;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    postMessage(payload, origin) {
      posted.push({ payload, origin });
    },
  };

  const fakeDocument = {
    documentElement: {
      style: {
        getPropertyValue(name) {
          return cssVars.get(name) ?? '';
        },
        setProperty(name, value) {
          cssVars.set(name, value);
        },
        removeProperty(name) {
          cssVars.delete(name);
        },
      },
    },
  };

  return { fakeWindow, fakeDocument, posted, cssVars };
}

test('mocks iOS WKWebView, Android JavascriptInterface, and RN WebView and restores globals on destroy', async () => {
  const { fakeWindow, fakeDocument, posted, cssVars } = createFakeEnv();
  const originalAndroid = { legacy: true };
  fakeWindow.AndroidInterface = originalAndroid;

  const mock = createBridgeMock({
    targetWindow: fakeWindow,
    targetDocument: fakeDocument,
    safeArea: 'iphone-notch',
    rules: [
      {
        id: 'ios-pay',
        adapter: 'ios-webkit',
        channel: 'requestPayment',
        reply: { mode: 'callback', callbackName: 'onPaymentResult', payload: { status: 'paid' } },
      },
      {
        id: 'android-sync',
        adapter: 'android-interface',
        channel: 'getDeviceToken',
        returnValue: 'tok_android_123',
      },
      {
        id: 'rn-echo',
        adapter: 'rn-webview',
        channel: 'PING',
        reply: { mode: 'postMessage', payload: { type: 'PONG', ok: true } },
      },
    ],
  });

  let callbackResult = null;
  fakeWindow.onPaymentResult = payload => {
    callbackResult = payload;
  };

  // 1. iOS WKWebView
  fakeWindow.webkit.messageHandlers.requestPayment.postMessage({ amount: 12000 });
  assert.deepEqual(callbackResult, { status: 'paid' });

  // 2. Android JavascriptInterface sync return
  const token = fakeWindow.AndroidInterface.getDeviceToken('checkout');
  assert.equal(token, 'tok_android_123');

  // 3. React Native WebView JSON string parsing + reverse postMessage
  fakeWindow.ReactNativeWebView.postMessage(JSON.stringify({ type: 'PING', seq: 1 }));
  assert.equal(posted.length, 1);
  assert.deepEqual(posted[0].payload, { type: 'PONG', ok: true });

  // 4. Safe Area CSS variables
  assert.equal(cssVars.get('--safe-area-inset-top'), `${SAFE_AREA_PRESETS['iphone-notch'].top}px`);
  assert.equal(cssVars.get('--safe-area-inset-bottom'), `${SAFE_AREA_PRESETS['iphone-notch'].bottom}px`);

  // 5. Timeline export schema
  const exported = JSON.parse(mock.exportTimelineJson());
  assert.equal(exported.schemaVersion, TIMELINE_SCHEMA_VERSION);
  assert.equal(exported.entries.length, 5); // 3 outgoing + 2 native replies

  // 6. Destroy restores all globals and CSS vars cleanly
  mock.destroy();
  assert.equal(fakeWindow.webkit, undefined);
  assert.equal(fakeWindow.ReactNativeWebView, undefined);
  assert.equal(fakeWindow.AndroidInterface, originalAndroid);
  assert.equal(cssVars.get('--safe-area-inset-top'), undefined);
});

test('supports built-in scenarios, delayed replies, throwError, and subscriber notifications', async () => {
  const { fakeWindow, fakeDocument } = createFakeEnv();
  const events = [];
  fakeWindow.addEventListener('native:paymentResult', ev => events.push(ev.detail));

  const notifications = [];
  const mock = createBridgeMock({
    targetWindow: fakeWindow,
    targetDocument: fakeDocument,
    scenario: 'payment-cancelled',
  });
  const unsub = mock.subscribe(list => notifications.push(list.length));

  assert.equal(mock.activeScenario, 'payment-cancelled');
  assert.ok(BUILT_IN_SCENARIOS['payment-cancelled']);

  fakeWindow.webkit.messageHandlers.requestPayment.postMessage({ orderId: 'ORD-1' });
  await new Promise(resolve => setTimeout(resolve, 90));
  assert.equal(events.length, 1);
  assert.equal(events[0].status, 'cancelled');
  assert.ok(notifications.length >= 2);

  mock.addRule({
    id: 'boom',
    channel: 'crashNative',
    throwError: 'NATIVE_BRIDGE_UNAVAILABLE',
  });
  assert.throws(
    () => fakeWindow.AndroidInterface.crashNative(),
    /NATIVE_BRIDGE_UNAVAILABLE/,
  );

  const timeline = mock.getTimeline();
  assert.equal(timeline[timeline.length - 1].status, 'error');

  unsub();
  mock.destroy();
});
