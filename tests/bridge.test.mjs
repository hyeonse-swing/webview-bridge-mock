import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  BUILT_IN_SCENARIOS,
  createBridgeMock,
  DEFAULT_MAX_TIMELINE_ENTRIES,
  PACKAGE_VERSION,
  parseTimelineJson,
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

test('invalid initial presets leave globals and Safe Area styles untouched', () => {
  const { fakeWindow, fakeDocument, cssVars } = createFakeEnv();
  Object.defineProperty(fakeWindow, 'AndroidInterface', { value: { original: true }, writable: true });
  cssVars.set('--safe-area-inset-top', '12px');
  const before = Object.getOwnPropertyDescriptors(fakeWindow);
  const options = { targetWindow: fakeWindow, targetDocument: fakeDocument };

  assert.throws(() => createBridgeMock({ ...options, scenario: 'unknown', safeArea: 'iphone-notch' }), /Unknown scenario preset/);
  assert.throws(() => createBridgeMock({ ...options, scenario: 'payment-success', safeArea: 'unknown' }), /Unknown Safe Area preset/);
  assert.deepEqual(Object.getOwnPropertyDescriptors(fakeWindow), before);
  assert.deepEqual([...cssVars], [['--safe-area-inset-top', '12px']]);
});

test('restores previously installed globals if an adapter cannot be installed', () => {
  const { fakeWindow, fakeDocument, cssVars } = createFakeEnv();
  Object.defineProperty(fakeWindow, 'webkit', { value: { original: true }, writable: true });
  Object.defineProperty(fakeWindow, 'ReactNativeWebView', { value: { readonly: true } });
  cssVars.set('--wbm-safe-area-top', '12px');
  const before = Object.getOwnPropertyDescriptors(fakeWindow);

  assert.throws(() => createBridgeMock({
    targetWindow: fakeWindow,
    targetDocument: fakeDocument,
    safeArea: 'iphone-notch',
  }), TypeError);
  assert.deepEqual(Object.getOwnPropertyDescriptors(fakeWindow), before);
  assert.deepEqual([...cssVars], [['--wbm-safe-area-top', '12px']]);
});

test('restores installed adapters and partial CSS writes when applying initial Safe Area fails', () => {
  const { fakeWindow, fakeDocument, cssVars } = createFakeEnv();
  const style = fakeDocument.documentElement.style;
  const priorities = new Map([['--safe-area-inset-top', 'important']]);
  cssVars.set('--safe-area-inset-top', '12px');
  const before = Object.getOwnPropertyDescriptors(fakeWindow);
  const setProperty = style.setProperty;
  style.getPropertyPriority = name => priorities.get(name) ?? '';
  style.setProperty = (name, value, priority = '') => {
    setProperty(name, value);
    priorities.set(name, priority);
    if (name === '--safe-area-inset-bottom') throw new Error('Safe Area write failed');
  };

  assert.throws(() => createBridgeMock({
    targetWindow: fakeWindow,
    targetDocument: fakeDocument,
    safeArea: 'iphone-notch',
  }), /Safe Area write failed/);
  assert.deepEqual(Object.getOwnPropertyDescriptors(fakeWindow), before);
  assert.deepEqual([...cssVars], [['--safe-area-inset-top', '12px']]);
  assert.equal(style.getPropertyPriority('--safe-area-inset-top'), 'important');
});

test('an invalid scenario switch keeps the active preset and custom rules', t => {
  const { fakeWindow, fakeDocument } = createFakeEnv();
  const mock = createBridgeMock({
    targetWindow: fakeWindow,
    targetDocument: fakeDocument,
    scenario: 'payment-success',
    rules: [{ id: 'verify', channel: 'verify', returnValue: 'retained' }],
  });
  t.after(() => mock.destroy());
  const bridge = fakeWindow.AndroidInterface;

  assert.throws(() => mock.setScenario('unknown'), /Unknown scenario preset/);
  assert.equal(mock.activeScenario, 'payment-success');
  assert.equal(bridge.requestPayment(), '{"accepted":true}');
  assert.equal(bridge.verify(), 'retained');

  mock.setScenario([{ id: 'custom-payment', channel: 'requestPayment', returnValue: 'custom' }]);
  assert.throws(() => mock.setScenario('constructor'), /Unknown scenario preset/);
  assert.equal(mock.activeScenario, 'custom');
  assert.equal(bridge.requestPayment(), 'custom');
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

test('enforces maxTimelineEntries ring buffer on 1,500+ rapid calls and roundtrips timeline JSON', () => {
  assert.equal(DEFAULT_MAX_TIMELINE_ENTRIES, 1000);

  for (const invalid of [0, -5, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => createBridgeMock({ maxTimelineEntries: invalid }),
      RangeError,
      `Expected RangeError for maxTimelineEntries=${String(invalid)}`,
    );
  }

  // 1. Default 1000-entry ring buffer under 1,500-call burst
  const { fakeWindow, fakeDocument } = createFakeEnv();
  const mock = createBridgeMock({
    targetWindow: fakeWindow,
    targetDocument: fakeDocument,
    safeArea: 'iphone-dynamic-island',
    scenario: 'payment-success',
  });

  for (let i = 1; i <= 1500; i += 1) {
    fakeWindow.AndroidInterface.trackEvent({ idx: i });
  }

  const timeline = mock.getTimeline();
  const stats = mock.getTimelineStats();
  assert.equal(timeline.length, 1000);
  assert.equal(timeline[0].seq, 501);
  assert.equal(timeline[0].payload.idx, 501);
  assert.equal(timeline[999].seq, 1500);
  assert.equal(timeline[999].payload.idx, 1500);
  assert.deepEqual(stats, {
    maxEntries: 1000,
    retainedCount: 1000,
    totalRecorded: 1500,
    evictedCount: 500,
  });

  // 2. exportTimeline / exportTimelineJson / parseTimelineJson roundtrip
  const exportedObj = mock.exportTimeline();
  const rawJson = mock.exportTimelineJson();
  const parsed = parseTimelineJson(rawJson);
  assert.equal(parsed.schemaVersion, TIMELINE_SCHEMA_VERSION);
  assert.equal(parsed.activeScenario, 'payment-success');
  assert.deepEqual(parsed.safeArea, SAFE_AREA_PRESETS['iphone-dynamic-island']);
  assert.equal(parsed.maxTimelineEntries, 1000);
  assert.equal(parsed.totalRecorded, 1500);
  assert.equal(parsed.evictedCount, 500);
  assert.equal(parsed.entries.length, 1000);
  assert.deepEqual(parsed.entries[0], exportedObj.entries[0]);
  assert.deepEqual(parsed.entries[999], exportedObj.entries[999]);

  // 3. Backward-compatible parse of v0.1.0/v0.1.1 timeline-1 JSON without stats fields
  const legacyParsed = parseTimelineJson(
    JSON.stringify({
      schemaVersion: TIMELINE_SCHEMA_VERSION,
      exportedAt: '2026-01-01T00:00:00.000Z',
      safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
      activeScenario: null,
      entries: [exportedObj.entries[999]],
    }),
  );
  assert.equal(legacyParsed.entries.length, 1);
  assert.equal(legacyParsed.totalRecorded, 1);
  assert.equal(legacyParsed.evictedCount, 0);

  // 4. Invalid timeline JSON rejection
  assert.throws(() => parseTimelineJson('not-json'), /Invalid timeline JSON/);
  assert.throws(
    () => parseTimelineJson(JSON.stringify({ schemaVersion: 'wrong/1', exportedAt: 'now', safeArea: {}, entries: [] })),
    /Unsupported timeline schemaVersion/,
  );

  // 5. clearTimeline resets retained/total/evicted while preserving monotonic seq
  mock.clearTimeline();
  assert.deepEqual(mock.getTimeline(), []);
  assert.deepEqual(mock.getTimelineStats(), {
    maxEntries: 1000,
    retainedCount: 0,
    totalRecorded: 0,
    evictedCount: 0,
  });
  fakeWindow.AndroidInterface.trackEvent({ idx: 1501 });
  assert.equal(mock.getTimeline()[0].seq, 1501);
  assert.equal(mock.getTimelineStats().totalRecorded, 1);
  assert.equal(mock.getTimelineStats().evictedCount, 0);

  mock.destroy();
});

test('dispatches rn-webview postMessage replies to both window and non-bubbling document without duplicating window', () => {
  const { fakeWindow, fakeDocument, posted } = createFakeEnv();
  const docEvents = [];
  fakeDocument.dispatchEvent = event => {
    docEvents.push(event);
    return true;
  };

  const mock = createBridgeMock({
    targetWindow: fakeWindow,
    targetDocument: fakeDocument,
    rules: [
      {
        id: 'rn-auto',
        adapter: 'rn-webview',
        channel: 'PING_AUTO',
        reply: { mode: 'postMessage', payload: { type: 'PONG_AUTO', ok: true } },
      },
      {
        id: 'rn-win-only',
        adapter: 'rn-webview',
        channel: 'PING_WIN',
        reply: { mode: 'postMessage', target: 'window', payload: { type: 'PONG_WIN' } },
      },
      {
        id: 'rn-doc-only',
        adapter: 'rn-webview',
        channel: 'PING_DOC',
        reply: { mode: 'postMessage', target: 'document', payload: { type: 'PONG_DOC' } },
      },
    ],
  });

  // 1. Default ('auto') with rn-webview active: dispatches once to window and once to document (bubbles: false)
  fakeWindow.ReactNativeWebView.postMessage(JSON.stringify({ type: 'PING_AUTO' }));
  assert.equal(posted.length, 1);
  assert.deepEqual(posted[0].payload, { type: 'PONG_AUTO', ok: true });
  assert.equal(docEvents.length, 1);
  assert.equal(docEvents[0].type, 'message');
  assert.deepEqual(docEvents[0].data, { type: 'PONG_AUTO', ok: true });
  assert.equal(docEvents[0].bubbles, false);
  assert.equal(docEvents[0].cancelable, false);

  // 2. Explicit target: 'window' -> window only
  fakeWindow.ReactNativeWebView.postMessage(JSON.stringify({ type: 'PING_WIN' }));
  assert.equal(posted.length, 2);
  assert.equal(docEvents.length, 1);

  // 3. Explicit target: 'document' -> document only
  fakeWindow.ReactNativeWebView.postMessage(JSON.stringify({ type: 'PING_DOC' }));
  assert.equal(posted.length, 2);
  assert.equal(docEvents.length, 2);
  assert.deepEqual(docEvents[1].data, { type: 'PONG_DOC' });

  mock.destroy();

  // 4. Without rn-webview adapter, 'auto' dispatches only to window; 'both' dispatches to both
  const env2 = createFakeEnv();
  const docEvents2 = [];
  env2.fakeDocument.dispatchEvent = event => {
    docEvents2.push(event);
    return true;
  };
  const iosOnlyMock = createBridgeMock({
    targetWindow: env2.fakeWindow,
    targetDocument: env2.fakeDocument,
    adapters: ['ios-webkit'],
  });
  iosOnlyMock.reply({ mode: 'postMessage', payload: { kind: 'ios-auto' } });
  assert.equal(env2.posted.length, 1);
  assert.equal(docEvents2.length, 0);

  iosOnlyMock.reply({ mode: 'postMessage', target: 'both', payload: { kind: 'forced-both' } });
  assert.equal(env2.posted.length, 2);
  assert.equal(docEvents2.length, 1);
  assert.deepEqual(docEvents2[0].data, { kind: 'forced-both' });
  iosOnlyMock.destroy();
});

test('PACKAGE_VERSION matches package.json and package-lock.json', async () => {
  const manifest = JSON.parse(await readFile(path.join(repoRoot, 'package.json'), 'utf8'));
  const lock = JSON.parse(await readFile(path.join(repoRoot, 'package-lock.json'), 'utf8'));
  const verifiedVersion = packageVersion(manifest, lock);
  assert.equal(PACKAGE_VERSION, verifiedVersion);
});

test('shared timelines omit bodies, raw errors and private channels, destroy erases retained data', () => {
  const { fakeWindow, fakeDocument } = createFakeEnv();
  const mock = createBridgeMock({ targetWindow: fakeWindow, targetDocument: fakeDocument });
  fakeWindow.ReactNativeWebView.postMessage(JSON.stringify({ email: 'private@example.invalid', note: 'fixtureSecret' }));
  assert.equal(mock.getTimeline().length, 1);
  assert.match(JSON.stringify(mock.getTimeline()), /fixtureSecret/);
  assert.doesNotMatch(mock.exportTimelineJson(), /fixtureSecret|private@example/);
  assert.equal(mock.exportTimeline().entries[0].payload, null);
  mock.destroy();
  assert.equal(mock.getTimeline().length, 0);
  assert.equal(mock.getTimelineStats().totalRecorded, 0);
});
