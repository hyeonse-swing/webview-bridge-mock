import { BUILT_IN_SCENARIOS, SAFE_AREA_PRESETS } from '../presets.js';
import type { BridgeMockHandle, BridgeTimelineEntry, SafeAreaPreset } from '../types.js';

export interface MountInspectorOptions {
  container?: HTMLElement;
  initiallyOpen?: boolean;
  title?: string;
}

export interface InspectorHandle {
  open(): void;
  close(): void;
  unmount(): void;
}

const STYLE_ID = 'wbm-inspector-styles';
const activeByHost = new WeakMap<HTMLElement, () => void>();

const INSPECTOR_CSS = `
.wbm-root {
  --wbm-paper: #faf9f6;
  --wbm-surface: #ffffff;
  --wbm-ink: #161614;
  --wbm-muted: #4b4b46;
  --wbm-line: #d4d2cc;
  --wbm-accent: #1d4ed8;
  --wbm-accent-ink: #ffffff;
  --wbm-pass-bg: #dcfce7;
  --wbm-pass-ink: #14532d;
  --wbm-fail-bg: #fee2e2;
  --wbm-fail-ink: #7f1d1d;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 2147483000;
  color: var(--wbm-ink);
}
@media (prefers-color-scheme: dark) {
  .wbm-root {
    --wbm-paper: #111110;
    --wbm-surface: #1c1c1a;
    --wbm-ink: #f4f3ef;
    --wbm-muted: #b5b4ad;
    --wbm-line: #34342f;
    --wbm-accent: #2563eb;
    --wbm-accent-ink: #ffffff;
    --wbm-pass-bg: #14532d;
    --wbm-pass-ink: #dcfce7;
    --wbm-fail-bg: #7f1d1d;
    --wbm-fail-ink: #fee2e2;
  }
}
.wbm-fab {
  background: var(--wbm-accent);
  color: var(--wbm-accent-ink);
  border: 0;
  border-radius: 999px;
  padding: 10px 16px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.22);
}
.wbm-fab:focus-visible, .wbm-btn:focus-visible, .wbm-select:focus-visible {
  outline: 2px solid var(--wbm-accent);
  outline-offset: 2px;
}
.wbm-panel {
  width: min(400px, calc(100vw - 32px));
  max-height: min(560px, calc(100vh - 80px));
  display: flex;
  flex-direction: column;
  background: var(--wbm-surface);
  color: var(--wbm-ink);
  border: 1px solid var(--wbm-line);
  border-radius: 12px;
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.24);
  overflow: hidden;
  margin-bottom: 10px;
}
.wbm-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 14px;
  border-bottom: 1px solid var(--wbm-line);
  background: var(--wbm-paper);
}
.wbm-title { margin: 0; font-size: 14px; font-weight: 700; }
.wbm-controls {
  padding: 10px 14px;
  display: grid;
  gap: 8px;
  border-bottom: 1px solid var(--wbm-line);
}
.wbm-field {
  display: grid;
  gap: 4px;
  font-size: 12px;
  font-weight: 600;
  color: var(--wbm-ink);
}
.wbm-select {
  background: var(--wbm-paper);
  color: var(--wbm-ink);
  border: 1px solid var(--wbm-line);
  border-radius: 6px;
  padding: 6px 8px;
  font-size: 12px;
}
.wbm-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.wbm-btn {
  background: var(--wbm-paper);
  color: var(--wbm-ink);
  border: 1px solid var(--wbm-line);
  border-radius: 6px;
  padding: 5px 10px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.wbm-list {
  list-style: none;
  margin: 0;
  padding: 10px 14px;
  overflow-y: auto;
  display: grid;
  gap: 8px;
  flex: 1;
}
.wbm-item {
  border: 1px solid var(--wbm-line);
  border-radius: 8px;
  padding: 8px 10px;
  background: var(--wbm-paper);
  font-size: 12px;
}
.wbm-item-head {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-weight: 600;
  margin-bottom: 4px;
}
.wbm-badge {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 700;
}
.wbm-badge--ok { background: var(--wbm-pass-bg); color: var(--wbm-pass-ink); }
.wbm-badge--error { background: var(--wbm-fail-bg); color: var(--wbm-fail-ink); }
.wbm-pre {
  margin: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--wbm-muted);
}
.wbm-empty {
  color: var(--wbm-muted);
  font-size: 12px;
  margin: 0;
}
`;

export function mountBridgeInspector(
  mock: BridgeMockHandle,
  options: MountInspectorOptions = {},
): InspectorHandle {
  if (typeof document === 'undefined') {
    throw new Error('mountBridgeInspector requires a browser DOM environment.');
  }

  const host = options.container ?? document.body;
  activeByHost.get(host)?.();

  if (!document.getElementById(STYLE_ID)) {
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = INSPECTOR_CSS;
    (document.head ?? document.documentElement).appendChild(style);
  }

  const root = document.createElement('aside');
  root.className = 'wbm-root';
  root.setAttribute('aria-label', options.title ?? 'WebView Bridge Inspector');

  const panel = document.createElement('section');
  panel.className = 'wbm-panel';
  panel.setAttribute('role', 'region');
  panel.setAttribute('aria-label', options.title ?? 'WebView Bridge Inspector Panel');

  const header = document.createElement('div');
  header.className = 'wbm-header';
  const titleEl = document.createElement('h2');
  titleEl.className = 'wbm-title';
  titleEl.textContent = options.title ?? 'WebView Bridge Inspector';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'wbm-btn';
  closeBtn.textContent = 'Close';
  closeBtn.setAttribute('aria-label', 'Close WebView Bridge Inspector');
  header.append(titleEl, closeBtn);

  const controls = document.createElement('div');
  controls.className = 'wbm-controls';

  const scenarioLabel = document.createElement('label');
  scenarioLabel.className = 'wbm-field';
  scenarioLabel.textContent = 'Scenario preset';
  const scenarioSelect = document.createElement('select');
  scenarioSelect.className = 'wbm-select';
  const emptyOpt = document.createElement('option');
  emptyOpt.value = '';
  emptyOpt.textContent = '(none)';
  scenarioSelect.appendChild(emptyOpt);
  for (const name of Object.keys(BUILT_IN_SCENARIOS)) {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    if (mock.activeScenario === name) opt.selected = true;
    scenarioSelect.appendChild(opt);
  }
  scenarioSelect.addEventListener('change', () => {
    if (!scenarioSelect.value) mock.clearRules();
    else mock.setScenario(scenarioSelect.value);
  });
  scenarioLabel.appendChild(scenarioSelect);

  const safeAreaLabel = document.createElement('label');
  safeAreaLabel.className = 'wbm-field';
  safeAreaLabel.textContent = 'Safe Area preset';
  const safeAreaSelect = document.createElement('select');
  safeAreaSelect.className = 'wbm-select';
  for (const name of Object.keys(SAFE_AREA_PRESETS) as SafeAreaPreset[]) {
    const opt = document.createElement('option');
    opt.value = name;
    const p = SAFE_AREA_PRESETS[name];
    opt.textContent = `${name} (${p.top}/${p.bottom}px)`;
    safeAreaSelect.appendChild(opt);
  }
  safeAreaSelect.addEventListener('change', () => {
    mock.setSafeArea(safeAreaSelect.value as SafeAreaPreset);
  });
  safeAreaLabel.appendChild(safeAreaSelect);

  const actions = document.createElement('div');
  actions.className = 'wbm-actions';
  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'wbm-btn';
  clearBtn.textContent = 'Clear timeline';
  clearBtn.addEventListener('click', () => mock.clearTimeline());

  let copyTimer: ReturnType<typeof setTimeout> | null = null;
  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'wbm-btn';
  copyBtn.textContent = 'Copy JSON';
  copyBtn.addEventListener('click', async () => {
    const json = mock.exportTimelineJson();
    try {
      await navigator.clipboard?.writeText(json);
      copyBtn.textContent = 'Copied';
      if (copyTimer !== null) clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        copyTimer = null;
        copyBtn.textContent = 'Copy JSON';
      }, 1500);
    } catch {
      copyBtn.textContent = 'Copy JSON';
    }
  });
  actions.append(clearBtn, copyBtn);
  controls.append(scenarioLabel, safeAreaLabel, actions);

  const list = document.createElement('ul');
  list.className = 'wbm-list';

  panel.append(header, controls, list);

  const fab = document.createElement('button');
  fab.type = 'button';
  fab.className = 'wbm-fab';
  fab.textContent = 'Bridge Mock (0)';
  fab.setAttribute('aria-expanded', String(Boolean(options.initiallyOpen)));

  let isOpen = Boolean(options.initiallyOpen);

  const renderOpenState = () => {
    panel.hidden = !isOpen;
    fab.setAttribute('aria-expanded', String(isOpen));
  };

  const MAX_RENDERED_ITEMS = 200;

  const renderList = (entries: readonly BridgeTimelineEntry[]) => {
    fab.textContent = `Bridge Mock (${entries.length})`;
    list.textContent = '';
    if (entries.length === 0) {
      const li = document.createElement('li');
      const p = document.createElement('p');
      p.className = 'wbm-empty';
      p.textContent = 'No bridge calls recorded yet.';
      li.appendChild(p);
      list.appendChild(li);
      return;
    }
    const visible =
      entries.length > MAX_RENDERED_ITEMS ? entries.slice(entries.length - MAX_RENDERED_ITEMS) : entries;
    for (const entry of [...visible].reverse()) {
      const li = document.createElement('li');
      li.className = 'wbm-item';
      const head = document.createElement('div');
      head.className = 'wbm-item-head';
      const nameSpan = document.createElement('span');
      nameSpan.textContent = `#${entry.seq} ${entry.direction} · ${entry.channel}`;
      const badge = document.createElement('span');
      badge.className = `wbm-badge wbm-badge--${entry.status}`;
      badge.textContent = entry.adapter;
      head.append(nameSpan, badge);
      const pre = document.createElement('pre');
      pre.className = 'wbm-pre';
      pre.textContent = entry.status === 'error' ? 'Error details hidden' : 'Payload hidden';
      li.append(head, pre);
      list.appendChild(li);
    }
    if (entries.length > MAX_RENDERED_ITEMS) {
      const li = document.createElement('li');
      const p = document.createElement('p');
      p.className = 'wbm-empty';
      p.textContent = `Showing latest ${MAX_RENDERED_ITEMS} of ${entries.length} entries.`;
      li.appendChild(p);
      list.appendChild(li);
    }
  };

  fab.addEventListener('click', () => {
    isOpen = !isOpen;
    renderOpenState();
  });
  closeBtn.addEventListener('click', () => {
    isOpen = false;
    renderOpenState();
    fab.focus();
  });

  const onKeyDown = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape' && isOpen) {
      isOpen = false;
      renderOpenState();
      fab.focus();
    }
  };
  document.addEventListener('keydown', onKeyDown);

  renderOpenState();
  const renderSafeList = () => renderList(mock.exportTimeline().entries);
  renderSafeList();
  const unsubscribe = mock.subscribe(renderSafeList);

  root.append(panel, fab);
  host.appendChild(root);

  let unmounted = false;
  const teardown = () => {
    if (unmounted) return;
    unmounted = true;
    if (copyTimer !== null) {
      clearTimeout(copyTimer);
      copyTimer = null;
    }
    unsubscribe();
    document.removeEventListener('keydown', onKeyDown);
    root.remove();
    if (activeByHost.get(host) === teardown) {
      activeByHost.delete(host);
    }
    if (!document.querySelector('.wbm-root')) {
      document.getElementById(STYLE_ID)?.remove();
    }
  };
  activeByHost.set(host, teardown);

  return {
    open() {
      isOpen = true;
      renderOpenState();
    },
    close() {
      isOpen = false;
      renderOpenState();
    },
    unmount: teardown,
  };
}
