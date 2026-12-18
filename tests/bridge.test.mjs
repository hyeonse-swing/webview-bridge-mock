import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  BUILT_IN_SCENARIOS,
  createBridgeMock,
  PACKAGE_VERSION,
  SAFE_AREA_PRESETS,
  TIMELINE_SCHEMA_VERSION,
} from '../dist/esm/index.js';
import { packageVersion } from '../scripts/npm-release.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

test('handles concurrent out-of-order replies and recovers cleanly after handler rejection, callback error, and timeout', async () => {
  const { fakeWindow, fakeDocument } = createFakeEnv();
  const mock = createBridgeMock({
    targetWindow: fakeWindow,
    targetDocument: fakeDocument,
    rules: [
      {
        id: 'slow-call',
        adapter: 'ios-webkit',
        channel: 'fetchProfile',
        delayMs: 80,
        reply: payload => ({
          mode: 'customEvent',
          eventName: 'native:rpcResult',
          payload: { reqId: payload.reqId, result: 'slow-ok' },
        }),
      },
      {
        id: 'fast-call',
        adapter: 'ios-webkit',
        channel: 'fetchBalance',
        delayMs: 10,
        reply: payload => ({
          mode: 'customEvent',
          eventName: 'native:rpcResult',
          payload: { reqId: payload.reqId, result: 'fast-ok' },
        }),
      },
      {
        id: 'reject-call',
        adapter: 'android-interface',
        channel: 'unstableAction',
        throwError: 'HANDLER_REJECTED',
      },
      {
        id: 'fragile-callback',
        adapter: 'ios-webkit',
        channel: 'fragileCallback',
        delayMs: 5,
        reply: {
          mode: 'callback',
          callbackName: 'onFragileCallback',
          payload: { step: 1 },
        },
      },
      {
        id: 'stalled-call',
        adapter: 'rn-webview',
        channel: 'STALLED_OP',
      },
    ],
  });

  const arrivalOrder = [];
  const pendingByReqId = new Map();
  fakeWindow.addEventListener('native:rpcResult', ev => {
    arrivalOrder.push(ev.detail.reqId);
    const resolve = pendingByReqId.get(ev.detail.reqId);
    if (resolve) {
      pendingByReqId.delete(ev.detail.reqId);
      resolve(ev.detail);
    }
  });

  const invokeRpc = (channel, reqId, timeoutMs = 300) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingByReqId.delete(reqId);
        reject(new Error(`TIMEOUT:${reqId}`));
      }, timeoutMs);
      pendingByReqId.set(reqId, detail => {
        clearTimeout(timer);
        resolve(detail);
      });
      if (channel === 'STALLED_OP') {
        fakeWindow.ReactNativeWebView.postMessage(JSON.stringify({ type: channel, reqId }));
      } else {
        fakeWindow.webkit.messageHandlers[channel].postMessage({ reqId });
      }
    });

  // 1. Concurrent calls resolve out-of-order (fast before slow)
  const slowPromise = invokeRpc('fetchProfile', 'req-slow');
  const fastPromise = invokeRpc('fetchBalance', 'req-fast');
  const [slowRes, fastRes] = await Promise.all([slowPromise, fastPromise]);
  assert.deepEqual(arrivalOrder, ['req-fast', 'req-slow']);
  assert.equal(fastRes.result, 'fast-ok');
  assert.equal(slowRes.result, 'slow-ok');

  // 2. Handler rejection via throwError
  assert.throws(() => fakeWindow.AndroidInterface.unstableAction({ attempt: 1 }), /HANDLER_REJECTED/);

  // 3. Throwing native reply callback is isolated and recorded as error
  fakeWindow.onFragileCallback = () => {
    throw new Error('CALLBACK_CRASH');
  };
  fakeWindow.webkit.messageHandlers.fragileCallback.postMessage({ attempt: 1 });
  await new Promise(resolve => setTimeout(resolve, 30));

  // 4. Client timeout on stalled call
  await assert.rejects(() => invokeRpc('STALLED_OP', 'req-timeout', 40), /TIMEOUT:req-timeout/);

  // 5. Recovery: subsequent calls across adapters still succeed cleanly
  mock.addRule({
    id: 'reject-call',
    adapter: 'android-interface',
    channel: 'unstableAction',
    returnValue: 'recovered-ok',
  });
  assert.equal(fakeWindow.AndroidInterface.unstableAction({ attempt: 2 }), 'recovered-ok');
  const postRecovery = await invokeRpc('fetchBalance', 'req-after-recovery');
  assert.equal(postRecovery.result, 'fast-ok');

  const errors = mock.getTimeline().filter(entry => entry.status === 'error');
  assert.equal(errors.length, 2);
  assert.equal(errors[0].error, 'HANDLER_REJECTED');
  assert.equal(errors[1].error, 'CALLBACK_CRASH');

  mock.destroy();
});

test('supports custom channel/handler overrides and clean teardown without leaked timers or listeners', async () => {
  const { fakeWindow, fakeDocument, cssVars } = createFakeEnv();
  const originalWebkit = { nativeMarker: 'keep-webkit' };
  const originalCustomBridge = { nativeMarker: 'keep-android' };
  fakeWindow.webkit = originalWebkit;
  fakeWindow.CustomNativeBridge = originalCustomBridge;

  const mock = createBridgeMock({
    targetWindow: fakeWindow,
    targetDocument: fakeDocument,
    androidNamespace: 'CustomNativeBridge',
    iosHandlers: ['customChannel'],
    androidMethods: ['syncAction'],
    safeArea: 'iphone-dynamic-island',
    rules: [
      {
        id: 'sync-rule',
        adapter: 'android-interface',
        channel: 'syncAction',
        returnValue: 'v1',
      },
      {
        id: 'delayed-custom',
        adapter: 'ios-webkit',
        channel: 'customChannel',
        delayMs: 60,
        reply: { mode: 'customEvent', eventName: 'native:customDone', payload: { ok: true } },
      },
    ],
  });

  // Override rule by same id
  assert.equal(fakeWindow.CustomNativeBridge.syncAction(), 'v1');
  mock.addRule({
    id: 'sync-rule',
    adapter: 'android-interface',
    channel: 'syncAction',
    returnValue: 'v2',
  });
  assert.equal(fakeWindow.CustomNativeBridge.syncAction(), 'v2');

  // Remove single rule and clear rules
  assert.equal(mock.removeRule('sync-rule'), true);
  assert.equal(mock.removeRule('non-existent'), false);
  assert.equal(fakeWindow.CustomNativeBridge.syncAction(), undefined);

  // Fire delayed reply, then destroy before timer elapses
  let delayedEventCount = 0;
  fakeWindow.addEventListener('native:customDone', () => {
    delayedEventCount += 1;
  });
  let notifyCount = 0;
  mock.subscribe(() => {
    notifyCount += 1;
  });

  fakeWindow.webkit.messageHandlers.customChannel.postMessage({ id: 1 });
  const notifyBeforeDestroy = notifyCount;

  mock.clearRules();
  assert.equal(mock.activeScenario, null);

  mock.destroy();
  mock.destroy(); // idempotent

  // Wait past delayed-custom timer to confirm pending timers were cancelled
  await new Promise(resolve => setTimeout(resolve, 90));
  assert.equal(delayedEventCount, 0);
  assert.equal(notifyCount, notifyBeforeDestroy);

  // Verify globals and CSS vars restored cleanly
  assert.equal(fakeWindow.webkit, originalWebkit);
  assert.equal(fakeWindow.CustomNativeBridge, originalCustomBridge);
  assert.equal(fakeWindow.ReactNativeWebView, undefined);
  assert.equal(cssVars.get('--safe-area-inset-top'), undefined);
});

test('PACKAGE_VERSION matches package.json and package-lock.json', async () => {
  const manifest = JSON.parse(await readFile(path.join(repoRoot, 'package.json'), 'utf8'));
  const lock = JSON.parse(await readFile(path.join(repoRoot, 'package-lock.json'), 'utf8'));
  const verifiedVersion = packageVersion(manifest, lock);
  assert.equal(PACKAGE_VERSION, verifiedVersion);
  assert.equal(manifest.version, '0.1.1');
});
