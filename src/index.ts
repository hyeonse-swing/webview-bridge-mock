export const PACKAGE_VERSION = '0.1.6' as const;

export {
  createBridgeMock,
  DEFAULT_MAX_TIMELINE_ENTRIES,
  parseTimelineJson,
} from './bridge.js';
export { BUILT_IN_SCENARIOS, SAFE_AREA_PRESETS } from './presets.js';
export {
  TIMELINE_SCHEMA_VERSION,
  type BridgeAdapterKind,
  type BridgeMockHandle,
  type BridgeMockOptions,
  type BridgeScenarioRule,
  type BridgeTimelineEntry,
  type BridgeTimelineExport,
  type BridgeTimelineStats,
  type PostMessageTarget,
  type ReplyConfig,
  type SafeAreaInsets,
  type SafeAreaPreset,
} from './types.js';
