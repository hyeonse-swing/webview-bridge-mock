import type { BridgeScenarioRule, SafeAreaInsets, SafeAreaPreset } from './types.js';

export const SAFE_AREA_PRESETS: Record<SafeAreaPreset, SafeAreaInsets> = {
  none: { top: 0, right: 0, bottom: 0, left: 0 },
  'iphone-notch': { top: 47, right: 0, bottom: 34, left: 0 },
  'iphone-dynamic-island': { top: 59, right: 0, bottom: 34, left: 0 },
  'android-gesture': { top: 24, right: 0, bottom: 16, left: 0 },
  'android-3button': { top: 24, right: 0, bottom: 48, left: 0 },
};

export const BUILT_IN_SCENARIOS: Record<string, readonly BridgeScenarioRule[]> = {
  'payment-success': [
    {
      id: 'payment-success',
      channel: 'requestPayment',
      delayMs: 40,
      returnValue: JSON.stringify({ accepted: true }),
      reply: {
        mode: 'customEvent',
        eventName: 'native:paymentResult',
        payload: { status: 'succeeded', receiptId: 'rcpt_mock_001' },
      },
    },
  ],
  'payment-cancelled': [
    {
      id: 'payment-cancelled',
      channel: 'requestPayment',
      delayMs: 40,
      returnValue: JSON.stringify({ accepted: true }),
      reply: {
        mode: 'customEvent',
        eventName: 'native:paymentResult',
        payload: { status: 'cancelled', reason: 'USER_CANCELLED' },
      },
    },
  ],
  'auth-timeout': [
    {
      id: 'auth-timeout',
      channel: 'requestAuth',
      delayMs: 120,
      reply: {
        mode: 'customEvent',
        eventName: 'native:authResult',
        payload: { status: 'timeout', code: 'AUTH_TIMEOUT' },
      },
    },
  ],
  'location-denied': [
    {
      id: 'location-denied',
      channel: 'requestLocation',
      delayMs: 20,
      reply: {
        mode: 'customEvent',
        eventName: 'native:locationResult',
        payload: { granted: false, code: 'PERMISSION_DENIED' },
      },
    },
  ],
  'deeplink-return': [
    {
      id: 'deeplink-return',
      channel: 'openExternal',
      delayMs: 30,
      reply: {
        mode: 'postMessage',
        payload: { type: 'native:deeplink', path: '/checkout/complete?source=app' },
      },
    },
  ],
};
