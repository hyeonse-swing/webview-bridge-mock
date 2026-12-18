export const TIMELINE_SCHEMA_VERSION = 'webview-bridge-mock/timeline-1' as const;

export type BridgeAdapterKind = 'ios-webkit' | 'android-interface' | 'rn-webview';

export type SafeAreaPreset =
  | 'none'
  | 'iphone-notch'
  | 'iphone-dynamic-island'
  | 'android-gesture'
  | 'android-3button';

export interface SafeAreaInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export type PostMessageTarget = 'auto' | 'window' | 'document' | 'both';

export interface ReplyConfig {
  mode: 'postMessage' | 'customEvent' | 'callback';
  eventName?: string;
  callbackName?: string;
  payload: unknown;
  origin?: string;
  target?: PostMessageTarget;
}

export interface BridgeScenarioRule {
  id: string;
  adapter?: BridgeAdapterKind;
  channel: string | RegExp;
  delayMs?: number;
  returnValue?: unknown;
  throwError?: string;
  reply?: ReplyConfig | ((payload: unknown, entry: BridgeTimelineEntry) => ReplyConfig | null);
  predicate?: (payload: unknown, entry: BridgeTimelineEntry) => boolean;
}

export interface BridgeTimelineEntry {
  id: string;
  seq: number;
  timestamp: string;
  direction: 'web->native' | 'native->web';
  adapter: BridgeAdapterKind | 'native-reply';
  channel: string;
  payload: unknown;
  durationMs?: number;
  matchedRuleId?: string;
  status: 'ok' | 'error';
  error?: string;
}

export interface BridgeTimelineStats {
  maxEntries: number;
  retainedCount: number;
  totalRecorded: number;
  evictedCount: number;
}

export interface BridgeTimelineExport {
  schemaVersion: typeof TIMELINE_SCHEMA_VERSION;
  exportedAt: string;
  safeArea: SafeAreaInsets;
  activeScenario: string | null;
  maxTimelineEntries: number;
  totalRecorded: number;
  evictedCount: number;
  entries: BridgeTimelineEntry[];
}

export interface BridgeMockOptions {
  targetWindow?: Record<string, unknown>;
  targetDocument?: Document | null;
  adapters?: readonly BridgeAdapterKind[];
  androidNamespace?: string;
  iosHandlers?: readonly string[];
  androidMethods?: readonly string[];
  rules?: readonly BridgeScenarioRule[];
  scenario?: string;
  safeArea?: SafeAreaPreset | SafeAreaInsets;
  maxTimelineEntries?: number;
}

export interface BridgeMockHandle {
  readonly activeScenario: string | null;
  addRule(rule: BridgeScenarioRule): void;
  removeRule(id: string): boolean;
  clearRules(): void;
  setScenario(nameOrRules: string | readonly BridgeScenarioRule[]): void;
  reply(config: ReplyConfig, options?: { channel?: string; delayMs?: number }): void;
  setSafeArea(presetOrInsets: SafeAreaPreset | SafeAreaInsets): SafeAreaInsets;
  getSafeArea(): SafeAreaInsets;
  getTimeline(): BridgeTimelineEntry[];
  getTimelineStats(): BridgeTimelineStats;
  clearTimeline(): void;
  exportTimeline(): BridgeTimelineExport;
  exportTimelineJson(): string;
  subscribe(listener: (entries: readonly BridgeTimelineEntry[]) => void): () => void;
  destroy(): void;
}
