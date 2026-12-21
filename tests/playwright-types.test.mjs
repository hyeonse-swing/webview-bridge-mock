import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

test('the public Playwright adapter accepts Playwright Page and void-returning wrappers', () => {
  execFileSync(process.execPath, [
    require.resolve('typescript/bin/tsc'),
    '--noEmit', '--strict', '--skipLibCheck', '--target', 'ES2022', '--module', 'NodeNext',
    fileURLToPath(new URL('./playwright-consumer.mts', import.meta.url)),
  ], { stdio: 'inherit' });
});
