# Security Policy

## Supported Versions

Security fixes are released on the latest `0.x` line of `@ihyeon/webview-bridge-mock`.

## Intended Usage & Safeguards

`@ihyeon/webview-bridge-mock` is designed strictly for **local development and automated testing** (unit tests, Playwright E2E, desktop browser preview). Do not ship it enabled in production end-user bundles.

- **Clean Teardown (`destroy()`):** Snapshots and restores original property descriptors for `window.webkit`, `window[androidNamespace]`, `window.ReactNativeWebView`, and Safe Area CSS variables.
- **Zero Runtime Dependencies & No Network Calls:** All bridge traffic stays strictly inside local browser/test memory.

## Reporting a Vulnerability

Please report security vulnerabilities privately via [GitHub Security Advisories](https://github.com/hyeonse-swing/webview-bridge-mock/security/advisories/new).
