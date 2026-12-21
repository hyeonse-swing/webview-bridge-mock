import { installPlaywrightBridge, type PlaywrightPageLike } from '@ihyeon/webview-bridge-mock/playwright';
import type { Page } from 'playwright';

declare const page: Page;
declare const legacyPage: Omit<PlaywrightPageLike, 'addInitScript'> & {
  addInitScript(script: string | ((arg: unknown) => void), arg?: unknown): Promise<void>;
};

await installPlaywrightBridge(page, { scenario: 'payment-success' });
await installPlaywrightBridge(legacyPage);
