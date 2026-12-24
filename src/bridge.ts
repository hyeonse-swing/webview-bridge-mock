import { BUILT_IN_SCENARIOS, SAFE_AREA_PRESETS } from './presets.js';
import {
  TIMELINE_SCHEMA_VERSION,
  type BridgeAdapterKind,
  type BridgeMockHandle,
  type BridgeMockOptions,
  type BridgeScenarioRule,
  type BridgeTimelineEntry,
  type BridgeTimelineExport,
  type BridgeTimelineStats,
  type ReplyConfig,
  type SafeAreaInsets,
  type SafeAreaPreset,
} from './types.js';

export const DEFAULT_MAX_TIMELINE_ENTRIES = 1000;

export function normalizeMaxTimelineEntries(value: number | undefined): number {
  if (value === undefined) return DEFAULT_MAX_TIMELINE_ENTRIES;
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value < 1) {
    throw new RangeError('maxTimelineEntries must be a positive finite integer.');
  }
  return value;
}

function resolveMessageOrigin(winObj: Record<string, unknown>, configuredOrigin?: string): string {
  if (configuredOrigin && configuredOrigin !== '*') return configuredOrigin;
  const loc = winObj.location;
  if (loc && typeof loc === 'object' && typeof (loc as { origin?: unknown }).origin === 'string') {
    const origin = (loc as { origin: string }).origin;
    if (origin && origin !== 'null') return origin;
  }
  return configuredOrigin ?? '*';
}

export function parseTimelineJson(json: string): BridgeTimelineExport {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    throw new Error(`Invalid timeline JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid timeline export: expected a JSON object.');
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schemaVersion !== TIMELINE_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported timeline schemaVersion "${String(obj.schemaVersion)}". Expected "${TIMELINE_SCHEMA_VERSION}".`,
    );
  }
  if (typeof obj.exportedAt !== 'string') {
    throw new Error('Invalid timeline export: missing exportedAt string.');
  }
  if (!obj.safeArea || typeof obj.safeArea !== 'object' || Array.isArray(obj.safeArea)) {
    throw new Error('Invalid timeline export: missing safeArea object.');
  }
  const sa = obj.safeArea as Record<string, unknown>;
  if (
    typeof sa.top !== 'number' ||
    typeof sa.right !== 'number' ||
    typeof sa.bottom !== 'number' ||
    typeof sa.left !== 'number'
  ) {
    throw new Error('Invalid timeline export: safeArea insets must be numbers.');
  }
  if (!Array.isArray(obj.entries)) {
    throw new Error('Invalid timeline export: entries must be an array.');
  }
  const entries = obj.entries as BridgeTimelineEntry[];
  for (const entry of entries) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof entry.id !== 'string' ||
      typeof entry.seq !== 'number' ||
      typeof entry.timestamp !== 'string' ||
      (entry.direction !== 'web->native' && entry.direction !== 'native->web') ||
      typeof entry.adapter !== 'string' ||
      typeof entry.channel !== 'string' ||
      (entry.status !== 'ok' && entry.status !== 'error')
    ) {
      throw new Error('Invalid timeline export: malformed timeline entry.');
    }
  }
  const evictedCount =
    typeof obj.evictedCount === 'number' && Number.isFinite(obj.evictedCount) && obj.evictedCount >= 0
      ? Math.floor(obj.evictedCount)
      : 0;
  const totalRecorded =
    typeof obj.totalRecorded === 'number' && Number.isFinite(obj.totalRecorded) && obj.totalRecorded >= entries.length
      ? Math.floor(obj.totalRecorded)
      : entries.length + evictedCount;
  const maxTimelineEntries =
    typeof obj.maxTimelineEntries === 'number' &&
    Number.isFinite(obj.maxTimelineEntries) &&
    obj.maxTimelineEntries >= 1
      ? Math.floor(obj.maxTimelineEntries)
      : Math.max(entries.length, DEFAULT_MAX_TIMELINE_ENTRIES);

  return {
    schemaVersion: TIMELINE_SCHEMA_VERSION,
    exportedAt: obj.exportedAt,
    safeArea: { top: sa.top, right: sa.right, bottom: sa.bottom, left: sa.left },
    activeScenario: typeof obj.activeScenario === 'string' ? obj.activeScenario : null,
    maxTimelineEntries,
    totalRecorded,
    evictedCount,
    entries,
  };
}

function cloneSafeValue(value: unknown): unknown {
  if (value === undefined || value === null || typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') {
    return value;
  }
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return String(value);
  }
}

function parseMaybeJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return value;
    }
  }
  return value;
}

function matchesChannel(pattern: string | RegExp, channel: string): boolean {
  if (typeof pattern === 'string') {
    return pattern === '*' || pattern === channel;
  }
  pattern.lastIndex = 0;
  return pattern.test(channel);
}

function normalizeSafeArea(input: SafeAreaPreset | SafeAreaInsets): SafeAreaInsets {
  if (typeof input === 'string') {
    const preset = SAFE_AREA_PRESETS[input];
    if (!Object.hasOwn(SAFE_AREA_PRESETS, input)) {
      throw new Error(`Unknown Safe Area preset "${input}".`);
    }
    return { ...preset };
  }
  return {
    top: Math.max(0, Number(input.top) || 0),
    right: Math.max(0, Number(input.right) || 0),
    bottom: Math.max(0, Number(input.bottom) || 0),
    left: Math.max(0, Number(input.left) || 0),
  };
}

export function createBridgeMock(options: BridgeMockOptions = {}): BridgeMockHandle {
  const win = (options.targetWindow ?? (typeof window !== 'undefined' ? (window as unknown as Record<string, unknown>) : (globalThis as unknown as Record<string, unknown>)));
  const doc = options.targetDocument !== undefined
    ? options.targetDocument
    : typeof document !== 'undefined'
      ? document
      : null;
  const adapters = new Set<BridgeAdapterKind>(
    options.adapters ?? ['ios-webkit', 'android-interface', 'rn-webview'],
  );
  const androidNamespace = options.androidNamespace ?? 'AndroidInterface';
  const maxEntries = normalizeMaxTimelineEntries(options.maxTimelineEntries);

  let destroyed = false;
  let seq = 0;
  let activeScenario: string | null = null;
  let currentSafeArea: SafeAreaInsets = { top: 0, right: 0, bottom: 0, left: 0 };
  let rules: BridgeScenarioRule[] = [];
  const ring: (BridgeTimelineEntry | undefined)[] = new Array(maxEntries);
  let ringHead = 0;
  let ringSize = 0;
  let totalRecorded = 0;
  let evictedCount = 0;
  const listeners = new Set<(entries: readonly BridgeTimelineEntry[]) => void>();
  const pendingTimers = new Set<ReturnType<typeof setTimeout>>();

  const restoreActions: Array<() => void> = [];
  const seenCssProperties = new WeakMap<CSSStyleDeclaration, Set<string>>();

  function getOrderedTimeline(): BridgeTimelineEntry[] {
    const out = new Array<BridgeTimelineEntry>(ringSize);
    for (let i = 0; i < ringSize; i += 1) {
      out[i] = ring[(ringHead + i) % maxEntries]!;
    }
    return out;
  }

  function notify(): void {
    if (listeners.size === 0) return;
    const snapshot = getOrderedTimeline();
    for (const listener of listeners) {
      try {
        listener(snapshot);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  function record(entry: Omit<BridgeTimelineEntry, 'id' | 'seq' | 'timestamp'>): BridgeTimelineEntry {
    seq += 1;
    const item: BridgeTimelineEntry = {
      id: `evt_${seq}`,
      seq,
      timestamp: new Date().toISOString(),
      direction: entry.direction,
      adapter: entry.adapter,
      channel: entry.channel,
      payload: cloneSafeValue(entry.payload),
      status: entry.status,
      ...(entry.durationMs !== undefined ? { durationMs: entry.durationMs } : {}),
      ...(entry.matchedRuleId !== undefined ? { matchedRuleId: entry.matchedRuleId } : {}),
      ...(entry.error !== undefined ? { error: entry.error } : {}),
    };
    if (ringSize < maxEntries) {
      ring[(ringHead + ringSize) % maxEntries] = item;
      ringSize += 1;
    } else {
      ring[ringHead] = item;
      ringHead = (ringHead + 1) % maxEntries;
      evictedCount += 1;
    }
    totalRecorded += 1;
    notify();
    return item;
  }

  function dispatchReply(config: ReplyConfig, channelHint?: string, delayMs?: number): void {
    if (destroyed) return;
    const channel = channelHint ?? config.eventName ?? config.callbackName ?? config.mode;
    const exec = () => {
      if (destroyed) return;
      try {
        if (config.mode === 'customEvent') {
          const eventName = config.eventName ?? 'native:message';
          const EventCtor = (win.CustomEvent ?? globalThis.CustomEvent) as typeof CustomEvent | undefined;
          const dispatch = win.dispatchEvent as ((ev: Event) => boolean) | undefined;
          if (EventCtor && typeof dispatch === 'function') {
            dispatch.call(win, new EventCtor(eventName, { detail: config.payload }));
          }
        } else if (config.mode === 'callback') {
          const cbName = config.callbackName;
          if (!cbName) throw new Error('Reply mode "callback" requires callbackName.');
          const fn = win[cbName];
          if (typeof fn === 'function') {
            (fn as (arg: unknown) => unknown)(config.payload);
          }
        } else {
          const target = config.target ?? 'auto';
          const shouldDispatchWindow = target === 'auto' || target === 'window' || target === 'both';
          const shouldDispatchDocument =
            target === 'document' ||
            target === 'both' ||
            (target === 'auto' && adapters.has('rn-webview'));

          const MsgEvent = (win.MessageEvent ?? globalThis.MessageEvent) as typeof MessageEvent | undefined;
          const eventOrigin = resolveMessageOrigin(win, config.origin);

          if (shouldDispatchWindow) {
            const post = win.postMessage as ((msg: unknown, targetOrigin: string) => void) | undefined;
            if (typeof post === 'function') {
              post.call(win, config.payload, config.origin ?? '*');
            } else if (typeof win.dispatchEvent === 'function' && MsgEvent) {
              (win.dispatchEvent as (ev: Event) => boolean).call(
                win,
                new MsgEvent('message', {
                  data: config.payload,
                  origin: eventOrigin,
                  bubbles: false,
                  cancelable: false,
                }),
              );
            }
          }

          if (shouldDispatchDocument && doc && typeof doc.dispatchEvent === 'function' && MsgEvent) {
            doc.dispatchEvent(
              new MsgEvent('message', {
                data: config.payload,
                origin: eventOrigin,
                bubbles: false,
                cancelable: false,
              }),
            );
          }
        }
        record({
          direction: 'native->web',
          adapter: 'native-reply',
          channel,
          payload: config.payload,
          durationMs: delayMs ?? 0,
          status: 'ok',
        });
      } catch (error) {
        record({
          direction: 'native->web',
          adapter: 'native-reply',
          channel,
          payload: config.payload,
          durationMs: delayMs ?? 0,
          status: 'error',
          error: error instanceof Error ? error.message : String(error),
        });
      }
    };

    if (delayMs && delayMs > 0) {
      const timer = setTimeout(() => {
        pendingTimers.delete(timer);
        exec();
      }, delayMs);
      pendingTimers.add(timer);
    } else {
      exec();
    }
  }

  function handleOutgoing(adapter: BridgeAdapterKind, channel: string, rawPayload: unknown): unknown {
    const payload = adapter === 'rn-webview' ? parseMaybeJson(rawPayload) : rawPayload;
    const probeEntry: BridgeTimelineEntry = {
      id: `evt_${seq + 1}`,
      seq: seq + 1,
      timestamp: new Date().toISOString(),
      direction: 'web->native',
      adapter,
      channel,
      payload: cloneSafeValue(payload),
      status: 'ok',
    };

    const matched = rules.find(rule => {
      if (rule.adapter && rule.adapter !== adapter) return false;
      if (!matchesChannel(rule.channel, channel)) return false;
      if (rule.predicate && !rule.predicate(payload, probeEntry)) return false;
      return true;
    });

    if (matched?.throwError) {
      record({
        direction: 'web->native',
        adapter,
        channel,
        payload,
        matchedRuleId: matched.id,
        status: 'error',
        error: matched.throwError,
      });
      throw new Error(matched.throwError);
    }

    const entry = record({
      direction: 'web->native',
      adapter,
      channel,
      payload,
      matchedRuleId: matched?.id,
      status: 'ok',
    });

    if (matched?.reply) {
      const resolvedReply =
        typeof matched.reply === 'function' ? matched.reply(payload, entry) : matched.reply;
      if (resolvedReply) {
        dispatchReply(resolvedReply, resolvedReply.eventName ?? resolvedReply.callbackName ?? channel, matched.delayMs);
      }
    }

    return matched?.returnValue;
  }

  function installGlobal(key: string, value: unknown): void {
    const original = Object.getOwnPropertyDescriptor(win, key);
    restoreActions.push(() => {
      if (original) Object.defineProperty(win, key, original);
      else delete win[key];
    });
    win[key] = value;
  }

  function installWebkit(): void {
    const handlerCache = new Map<string, { postMessage: (payload: unknown) => unknown }>();
    const getHandler = (name: string) => {
      let handler = handlerCache.get(name);
      if (!handler) {
        handler = {
          postMessage: (payload: unknown) => handleOutgoing('ios-webkit', name, payload),
        };
        handlerCache.set(name, handler);
      }
      return handler;
    };
    for (const name of options.iosHandlers ?? []) {
      getHandler(name);
    }
    const messageHandlers = new Proxy<Record<string, unknown>>(
      Object.fromEntries(handlerCache.entries()),
      {
        get(_target, prop) {
          if (typeof prop !== 'string') return undefined;
          return getHandler(prop);
        },
        has() {
          return true;
        },
      },
    );
    const prevWebkit = typeof win.webkit === 'object' && win.webkit !== null ? (win.webkit as Record<string, unknown>) : {};
    installGlobal('webkit', { ...prevWebkit, messageHandlers });
  }

  function installAndroid(): void {
    const methodCache = new Map<string, (...args: unknown[]) => unknown>();
    const getMethod = (name: string) => {
      let fn = methodCache.get(name);
      if (!fn) {
        fn = (...args: unknown[]) => {
          const payload = args.length <= 1 ? args[0] : args;
          return handleOutgoing('android-interface', name, payload);
        };
        methodCache.set(name, fn);
      }
      return fn;
    };
    for (const name of options.androidMethods ?? []) {
      getMethod(name);
    }
    const mock = new Proxy<Record<string, unknown>>(
      Object.fromEntries(methodCache.entries()),
      {
        get(_target, prop) {
          if (typeof prop !== 'string' || prop === 'then') return undefined;
          return getMethod(prop);
        },
      },
    );
    installGlobal(androidNamespace, mock);
  }

  function installReactNative(): void {
    installGlobal('ReactNativeWebView', {
      postMessage: (data: unknown) => {
        const parsed = parseMaybeJson(data);
        const channel =
          parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof (parsed as Record<string, unknown>).type === 'string'
            ? String((parsed as Record<string, unknown>).type)
            : 'postMessage';
        return handleOutgoing('rn-webview', channel, data);
      },
    });
  }

  function setSafeArea(presetOrInsets: SafeAreaPreset | SafeAreaInsets): SafeAreaInsets {
    const insets = normalizeSafeArea(presetOrInsets);
    const style = doc?.documentElement?.style;
    if (style) {
      let seen = seenCssProperties.get(style);
      if (!seen) {
        seen = new Set<string>();
        seenCssProperties.set(style, seen);
      }
      for (const prefix of ['--safe-area-inset-', '--wbm-safe-area-']) {
        for (const side of ['top', 'right', 'bottom', 'left'] as const) {
          const name = prefix + side;
          if (!seen.has(name)) {
            const original = style.getPropertyValue(name);
            const priority = style.getPropertyPriority?.(name) ?? '';
            restoreActions.push(() => {
              if (
                style.getPropertyValue(name) === original &&
                (style.getPropertyPriority?.(name) ?? '') === priority
              ) return;
              if (original) style.setProperty(name, original, priority);
              else style.removeProperty(name);
            });
            seen.add(name);
          }
          style.setProperty(name, `${insets[side]}px`);
        }
      }
    }
    currentSafeArea = insets;
    return { ...currentSafeArea };
  }

  function setScenario(nameOrRules: string | readonly BridgeScenarioRule[]): void {
    if (typeof nameOrRules === 'string') {
      if (!Object.hasOwn(BUILT_IN_SCENARIOS, nameOrRules)) {
        throw new Error(`Unknown scenario preset "${nameOrRules}". Available: ${Object.keys(BUILT_IN_SCENARIOS).join(', ')}`);
      }
      rules = [...BUILT_IN_SCENARIOS[nameOrRules]];
      activeScenario = nameOrRules;
    } else {
      rules = [...nameOrRules];
      activeScenario = 'custom';
    }
  }

  function resetTimeline(): void {
    ring.fill(undefined);
    ringHead = ringSize = totalRecorded = evictedCount = 0;
  }

  // Assertions use the in-memory timeline. Never copy arbitrary payloads to a shared file.
  function sharedLabel(value: string): string {
    return /^[a-z][a-z0-9_.:-]{0,79}$/i.test(value) && !/\d{6}|(?:token|secret|password)[_.:-]/i.test(value)
      ? value : '[redacted]';
  }

  function sharedTimeline(): BridgeTimelineExport {
    return {
      schemaVersion: TIMELINE_SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      safeArea: { ...currentSafeArea },
      activeScenario: activeScenario === null ? null : sharedLabel(activeScenario),
      maxTimelineEntries: maxEntries,
      totalRecorded,
      evictedCount,
      entries: getOrderedTimeline().map(entry => ({
        ...entry,
        channel: sharedLabel(entry.channel),
        payload: null,
        ...(entry.error !== undefined ? { error: '[redacted]' } : {}),
        ...(entry.matchedRuleId !== undefined ? { matchedRuleId: sharedLabel(entry.matchedRuleId) } : {}),
      })),
    };
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    for (const timer of pendingTimers) {
      clearTimeout(timer);
    }
    pendingTimers.clear();
    listeners.clear();
    resetTimeline();
    rules.length = 0;
    activeScenario = null;
    const errors: unknown[] = [];
    for (const restore of restoreActions.reverse()) {
      try {
        restore();
      } catch (error) {
        errors.push(error);
      }
    }
    restoreActions.length = 0;
    if (errors.length > 0) {
      throw new AggregateError(errors, 'Could not restore the WebView bridge mock.');
    }
  }

  if (options.scenario) {
    setScenario(options.scenario);
  }
  if (options.rules && options.rules.length > 0) {
    rules.push(...options.rules);
  }
  const initialSafeArea = options.safeArea ? normalizeSafeArea(options.safeArea) : undefined;
  try {
    if (adapters.has('ios-webkit')) installWebkit();
    if (adapters.has('android-interface')) installAndroid();
    if (adapters.has('rn-webview')) installReactNative();
    if (initialSafeArea) setSafeArea(initialSafeArea);
  } catch (error) {
    try {
      destroy();
    } catch (restoreError) {
      throw new AggregateError([error, restoreError], 'WebView bridge mock installation and cleanup failed.');
    }
    throw error;
  }

  return {
    get activeScenario() {
      return activeScenario;
    },
    addRule(rule) {
      const idx = rules.findIndex(r => r.id === rule.id);
      if (idx >= 0) rules[idx] = rule;
      else rules.push(rule);
    },
    removeRule(id) {
      const idx = rules.findIndex(r => r.id === id);
      if (idx < 0) return false;
      rules.splice(idx, 1);
      return true;
    },
    clearRules() {
      rules.length = 0;
      activeScenario = null;
    },
    setScenario,
    reply(config, replyOpts) {
      dispatchReply(config, replyOpts?.channel, replyOpts?.delayMs);
    },
    setSafeArea,
    getSafeArea() {
      return { ...currentSafeArea };
    },
    getTimeline() {
      return getOrderedTimeline();
    },
    getTimelineStats(): BridgeTimelineStats {
      return {
        maxEntries,
        retainedCount: ringSize,
        totalRecorded,
        evictedCount,
      };
    },
    clearTimeline() {
      resetTimeline();
      notify();
    },
    exportTimeline: sharedTimeline,
    exportTimelineJson() {
      const payload = sharedTimeline();
      return `${JSON.stringify(payload, null, 2)}\n`;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    destroy,
  };
}
