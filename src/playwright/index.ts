import { normalizeMaxTimelineEntries } from '../bridge.js';
import { BUILT_IN_SCENARIOS, SAFE_AREA_PRESETS } from '../presets.js';
import type {
  BridgeAdapterKind,
  BridgeTimelineEntry,
  BridgeTimelineStats,
  ReplyConfig,
  SafeAreaInsets,
  SafeAreaPreset,
} from '../types.js';

export interface PlaywrightPageLike {
  addInitScript(script: string | ((arg: any) => void), arg?: any): Promise<unknown>;
  evaluate<R, Arg = void>(fn: (arg: Arg) => R, arg?: Arg): Promise<R>;
  waitForFunction<Arg = void>(
    fn: (arg: Arg) => unknown,
    arg?: Arg,
    options?: { timeout?: number },
  ): Promise<unknown>;
}

export interface SerializableRule {
  id: string;
  adapter?: BridgeAdapterKind;
  channel: string;
  delayMs?: number;
  returnValue?: unknown;
  throwError?: string;
  reply?: ReplyConfig;
}

export interface PlaywrightBridgeOptions {
  adapters?: readonly BridgeAdapterKind[];
  androidNamespace?: string;
  scenario?: string;
  rules?: readonly SerializableRule[];
  safeArea?: SafeAreaPreset | SafeAreaInsets;
  maxTimelineEntries?: number;
}

export interface PlaywrightBridgeController {
  getTimeline(): Promise<BridgeTimelineEntry[]>;
  getTimelineStats(): Promise<BridgeTimelineStats>;
  clearTimeline(): Promise<void>;
  setScenario(nameOrRules: string | readonly SerializableRule[]): Promise<void>;
  setSafeArea(presetOrInsets: SafeAreaPreset | SafeAreaInsets): Promise<SafeAreaInsets>;
  reply(config: ReplyConfig, options?: { channel?: string; delayMs?: number }): Promise<void>;
  expectCall(
    channel: string,
    options?: { adapter?: BridgeAdapterKind; timeoutMs?: number },
  ): Promise<BridgeTimelineEntry>;
}

function serializePresetRules(scenario?: string): SerializableRule[] {
  if (!scenario) return [];
  const preset = BUILT_IN_SCENARIOS[scenario];
  if (!preset) {
    throw new Error(`Unknown scenario preset "${scenario}".`);
  }
  return preset.map(rule => ({
    id: rule.id,
    adapter: rule.adapter,
    channel: typeof rule.channel === 'string' ? rule.channel : rule.channel.source,
    delayMs: rule.delayMs,
    returnValue: rule.returnValue,
    throwError: rule.throwError,
    reply: typeof rule.reply === 'function' ? undefined : rule.reply,
  }));
}

function resolveSafeArea(input?: SafeAreaPreset | SafeAreaInsets): SafeAreaInsets | null {
  if (!input) return null;
  if (typeof input === 'string') {
    const preset = SAFE_AREA_PRESETS[input];
    if (!preset) throw new Error(`Unknown Safe Area preset "${input}".`);
    return { ...preset };
  }
  return {
    top: Math.max(0, Number(input.top) || 0),
    right: Math.max(0, Number(input.right) || 0),
    bottom: Math.max(0, Number(input.bottom) || 0),
    left: Math.max(0, Number(input.left) || 0),
  };
}

export async function installPlaywrightBridge(
  page: PlaywrightPageLike,
  options: PlaywrightBridgeOptions = {},
): Promise<PlaywrightBridgeController> {
  const initialConfig = {
    adapters: options.adapters ?? ['ios-webkit', 'android-interface', 'rn-webview'],
    androidNamespace: options.androidNamespace ?? 'AndroidInterface',
    rules: [...serializePresetRules(options.scenario), ...(options.rules ?? [])],
    safeArea: resolveSafeArea(options.safeArea),
    maxTimelineEntries: normalizeMaxTimelineEntries(options.maxTimelineEntries),
  };

  await page.addInitScript((cfg: typeof initialConfig) => {
    const win = window as unknown as Record<string, unknown>;
    const maxEntries = cfg.maxTimelineEntries;
    const ring: (BridgeTimelineEntry | undefined)[] = new Array(maxEntries);
    let ringHead = 0;
    let ringSize = 0;
    let totalRecorded = 0;
    let evictedCount = 0;
    let rules: SerializableRule[] = Array.isArray(cfg.rules) ? cfg.rules.slice() : [];
    let seq = 0;
    let currentSafeArea: SafeAreaInsets = { top: 0, right: 0, bottom: 0, left: 0 };

    const cloneVal = (v: unknown) => {
      try { return JSON.parse(JSON.stringify(v)); } catch { return String(v); }
    };
    const parseJson = (v: unknown) => {
      if (typeof v !== 'string') return v;
      const t = v.trim();
      if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
        try { return JSON.parse(t); } catch { return v; }
      }
      return v;
    };

    const getOrderedTimeline = (): BridgeTimelineEntry[] => {
      const out = new Array<BridgeTimelineEntry>(ringSize);
      for (let i = 0; i < ringSize; i += 1) {
        out[i] = ring[(ringHead + i) % maxEntries]!;
      }
      return out;
    };

    const record = (entry: Omit<BridgeTimelineEntry, 'id' | 'seq' | 'timestamp'>) => {
      seq += 1;
      const item: BridgeTimelineEntry = {
        id: `evt_${seq}`,
        seq,
        timestamp: new Date().toISOString(),
        direction: entry.direction,
        adapter: entry.adapter,
        channel: entry.channel,
        payload: cloneVal(entry.payload),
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
      return item;
    };

    const applySafeArea = (insets: SafeAreaInsets) => {
      currentSafeArea = { ...insets };
      const applyToRoot = () => {
        const root = document.documentElement;
        if (!root) return;
        root.style.setProperty('--safe-area-inset-top', `${insets.top}px`);
        root.style.setProperty('--safe-area-inset-right', `${insets.right}px`);
        root.style.setProperty('--safe-area-inset-bottom', `${insets.bottom}px`);
        root.style.setProperty('--safe-area-inset-left', `${insets.left}px`);
        root.style.setProperty('--wbm-safe-area-top', `${insets.top}px`);
        root.style.setProperty('--wbm-safe-area-right', `${insets.right}px`);
        root.style.setProperty('--wbm-safe-area-bottom', `${insets.bottom}px`);
        root.style.setProperty('--wbm-safe-area-left', `${insets.left}px`);
      };
      if (document.documentElement) applyToRoot();
      else document.addEventListener('DOMContentLoaded', applyToRoot, { once: true });
      return { ...currentSafeArea };
    };

    const dispatchReply = (reply: ReplyConfig, channelHint?: string, delayMs?: number) => {
      const channel = channelHint ?? reply.eventName ?? reply.callbackName ?? reply.mode;
      const run = () => {
        try {
          if (reply.mode === 'customEvent') {
            window.dispatchEvent(new CustomEvent(reply.eventName ?? 'native:message', { detail: reply.payload }));
          } else if (reply.mode === 'callback' && reply.callbackName) {
            const fn = win[reply.callbackName];
            if (typeof fn === 'function') (fn as (arg: unknown) => void)(reply.payload);
          } else {
            const target = reply.target ?? 'auto';
            const shouldDispatchWindow = target === 'auto' || target === 'window' || target === 'both';
            const shouldDispatchDocument =
              target === 'document' ||
              target === 'both' ||
              (target === 'auto' && cfg.adapters.includes('rn-webview'));
            const pageOrigin =
              window.location && window.location.origin && window.location.origin !== 'null'
                ? window.location.origin
                : '*';
            const eventOrigin =
              reply.origin && reply.origin !== '*' ? reply.origin : pageOrigin;

            if (shouldDispatchWindow) {
              window.postMessage(reply.payload, reply.origin ?? '*');
            }
            if (shouldDispatchDocument && typeof document !== 'undefined' && typeof document.dispatchEvent === 'function') {
              document.dispatchEvent(
                new MessageEvent('message', {
                  data: reply.payload,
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
            payload: reply.payload,
            durationMs: delayMs ?? 0,
            status: 'ok',
          });
        } catch (err) {
          record({
            direction: 'native->web',
            adapter: 'native-reply',
            channel,
            payload: reply.payload,
            durationMs: delayMs ?? 0,
            status: 'error',
            error: err instanceof Error ? err.message : String(err),
          });
        }
      };
      if (delayMs && delayMs > 0) setTimeout(run, delayMs);
      else run();
    };

    const handleOutgoing = (adapter: BridgeAdapterKind, channel: string, rawPayload: unknown) => {
      const payload = adapter === 'rn-webview' ? parseJson(rawPayload) : rawPayload;
      const matched = rules.find(r => (!r.adapter || r.adapter === adapter) && (r.channel === '*' || r.channel === channel));
      if (matched?.throwError) {
        record({ direction: 'web->native', adapter, channel, payload, matchedRuleId: matched.id, status: 'error', error: matched.throwError });
        throw new Error(matched.throwError);
      }
      record({ direction: 'web->native', adapter, channel, payload, matchedRuleId: matched?.id, status: 'ok' });
      if (matched?.reply) {
        dispatchReply(matched.reply, matched.reply.eventName ?? matched.reply.callbackName ?? channel, matched.delayMs);
      }
      return matched?.returnValue;
    };

    if (cfg.adapters.includes('ios-webkit')) {
      const cache = new Map<string, { postMessage: (p: unknown) => unknown }>();
      const messageHandlers = new Proxy<Record<string, unknown>>({}, {
        get(_t, prop) {
          if (typeof prop !== 'string') return undefined;
          let h = cache.get(prop);
          if (!h) {
            h = { postMessage: (p: unknown) => handleOutgoing('ios-webkit', prop, p) };
            cache.set(prop, h);
          }
          return h;
        },
        has: () => true,
      });
      win.webkit = { ...(typeof win.webkit === 'object' && win.webkit ? win.webkit : {}), messageHandlers };
    }

    if (cfg.adapters.includes('android-interface')) {
      const cache = new Map<string, (...args: unknown[]) => unknown>();
      win[cfg.androidNamespace] = new Proxy<Record<string, unknown>>({}, {
        get(_t, prop) {
          if (typeof prop !== 'string' || prop === 'then') return undefined;
          let fn = cache.get(prop);
          if (!fn) {
            fn = (...args: unknown[]) => handleOutgoing('android-interface', prop, args.length <= 1 ? args[0] : args);
            cache.set(prop, fn);
          }
          return fn;
        },
      });
    }

    if (cfg.adapters.includes('rn-webview')) {
      win.ReactNativeWebView = {
        postMessage: (data: unknown) => {
          const parsed = parseJson(data);
          const channel =
            parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof (parsed as Record<string, unknown>).type === 'string'
              ? String((parsed as Record<string, unknown>).type)
              : 'postMessage';
          return handleOutgoing('rn-webview', channel, data);
        },
      };
    }

    if (cfg.safeArea) {
      applySafeArea(cfg.safeArea);
    }

    win.__webviewBridgeMock = {
      getTimeline: getOrderedTimeline,
      getTimelineStats: (): BridgeTimelineStats => ({
        maxEntries,
        retainedCount: ringSize,
        totalRecorded,
        evictedCount,
      }),
      clearTimeline: () => {
        ring.fill(undefined);
        ringHead = 0;
        ringSize = 0;
        totalRecorded = 0;
        evictedCount = 0;
      },
      setRules: (nextRules: SerializableRule[]) => { rules = Array.isArray(nextRules) ? nextRules.slice() : []; },
      setSafeArea: applySafeArea,
      reply: dispatchReply,
    };
  }, initialConfig);

  const getTimeline = async (): Promise<BridgeTimelineEntry[]> =>
    page.evaluate(() => (window as any).__webviewBridgeMock.getTimeline());

  return {
    getTimeline,
    async getTimelineStats() {
      return page.evaluate(() => (window as any).__webviewBridgeMock.getTimelineStats());
    },
    async clearTimeline() {
      await page.evaluate(() => (window as any).__webviewBridgeMock.clearTimeline());
    },
    async setScenario(nameOrRules) {
      const nextRules = typeof nameOrRules === 'string' ? serializePresetRules(nameOrRules) : [...nameOrRules];
      await page.evaluate((r: SerializableRule[]) => (window as any).__webviewBridgeMock.setRules(r), nextRules);
    },
    async setSafeArea(presetOrInsets) {
      const resolved = resolveSafeArea(presetOrInsets)!;
      return page.evaluate((s: SafeAreaInsets) => (window as any).__webviewBridgeMock.setSafeArea(s), resolved);
    },
    async reply(config, replyOpts) {
      await page.evaluate(
        (arg: { config: ReplyConfig; channel?: string; delayMs?: number }) =>
          (window as any).__webviewBridgeMock.reply(arg.config, arg.channel, arg.delayMs),
        { config, channel: replyOpts?.channel, delayMs: replyOpts?.delayMs },
      );
    },
    async expectCall(channel, expectOpts = {}) {
      const timeout = expectOpts.timeoutMs ?? 5_000;
      await page.waitForFunction(
        (arg: { channel: string; adapter?: BridgeAdapterKind }) => {
          const list: BridgeTimelineEntry[] = (window as any).__webviewBridgeMock?.getTimeline?.() ?? [];
          return list.some(
            e =>
              e.direction === 'web->native' &&
              e.channel === arg.channel &&
              (!arg.adapter || e.adapter === arg.adapter),
          );
        },
        { channel, adapter: expectOpts.adapter },
        { timeout },
      );
      const entries = await getTimeline();
      const hit = [...entries]
        .reverse()
        .find(
          e =>
            e.direction === 'web->native' &&
            e.channel === channel &&
            (!expectOpts.adapter || e.adapter === expectOpts.adapter),
        );
      if (!hit) {
        throw new Error(`Expected WebView bridge call "${channel}" was not found.`);
      }
      return hit;
    },
  };
}
