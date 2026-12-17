export const PACKAGE_VERSION = '0.1.0' as const;

export { createBridgeMock } from './bridge.js';
export { BUILT_IN_SCENARIOS, SAFE_AREA_PRESETS } from './presets.js';
export {
  TIMELINE_SCHEMA_VERSION,
  type BridgeAdapterKind,
  type BridgeMockHandle,
  type BridgeMockOptions,
  type BridgeScenarioRule,
  type BridgeTimelineEntry,
  type BridgeTimelineExport,
  type ReplyConfig,
  type SafeAreaInsets,
  type SafeAreaPreset,
} from './types.js';
