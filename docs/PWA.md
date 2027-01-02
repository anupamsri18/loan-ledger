# Loan Ledger PWA — installation and verification

> **Feature 03 update:** [AUTH.md](AUTH.md) specifies the implemented Supabase Auth, PostgreSQL schema, server-enforced RBAC, migration, offline-cache and verification policy. It supersedes local-only architecture/storage assumptions below.

## Install and use
- Open the production HTTPS URL https://loan-ledger-pryj.netlify.app/ while online. The first visit presents the app's install dialog once per browser tab session. Select **Install app** when supported or use the displayed instructions. Select **Not now** to keep using the browser; the header Install app button remains available.
- Android / Chrome or Edge: tap Install app, or use the browser menu's install/home screen option.
- iPhone / iPad: open in Safari, use Share → Add to Home Screen (enable Open as Web App if offered), then Add. The native prompt is not available through the same browser API on all platforms.
- Desktop Chrome/Edge: use Install app or the install icon/menu in the browser. The resulting app opens in its own standalone window and can be pinned to the taskbar or dock. Other browsers may only support shortcuts or bookmarks.
- Launch the installed icon after a successful first online load and the **Available offline** status. No account or network is required for local calculations and records. Data belongs to the browser/app origin and profile: platform/browser differences can isolate installed storage, and clearing site data or losing a device may erase records. Export CSV before switching browsers/devices, installation experiments or upgrades. No automatic cross-device sync or guaranteed durable storage.

The in-page dialog is optional and never silently installs software. A real browser/OS confirmation can only appear when the browser supports it and the user initiates installation. The app detects standalone display mode and hides its install button there.

## Design
- Manifest: `public/manifest.webmanifest`, standalone display, root scope and start URL, 192/512 PNG icons, maskable icon and iOS touch icon.
- UI: `public/pwa.js` and install dialog in `public/index.html`; native prompt when available, accessible dialog and manual fallback.
- Worker: `public/sw.js`, all-or-nothing shell precache, exact allowlist of app static files; no loan records or arbitrary API requests in Cache Storage. HTTPS or localhost is required; first load needs connectivity.
- Build: `prepare-pwa.cjs` hashes every shell asset and canonical worker, writes a deterministic release identifier to the deployed worker after tests pass. Netlify revalidates the worker, manifest and HTML. No credentials or new runtime dependencies. Do not publish the raw unbuilt development worker as production updates.
- Existing clients stay on the older complete release while an update waits. The UI tells users to finish editing and close all app windows/tabs, then reopen. This avoids forced reloads, but updates are not instantaneous while an old instance remains open. On activation, only older Loan Ledger shell caches are cleaned up, never IndexedDB or the retained legacy LocalStorage migration source. See [relationship storage and recovery](RELATIONSHIPS.md).
- PWA support is a partial LL-11 implementation. Full mobile browser matrix, installed-mode persistence, incompatible DB migration, and rollback tests remain release gates.

## Verification checklist (each production release)
Use synthetic loan records only. Test Android Chrome, iOS Safari, Windows Chrome/Edge and macOS browser as available. Record OS/browser, commit, deploy permalink, date and actual result; never mark untested items as passed.

| Check | Expected result |
|---|---|
| GitHub Actions | Syntax checks and smoke tests pass; record run URL. |
| Netlify build | Same tests pass; log prints PWA shell release hash; production deployment corresponds to commit. |
| HTTPS and manifest | Root app opens over HTTPS; manifest loads; name, icons, scope, start URL and standalone display correct. |
| First visit/install | Fresh browser profile opens; in-page installation dialog appears; click Not now, reopen using header button. Native prompt only on supported browser; iOS manual flow works. |
| Installed launch | Home screen/desktop icon opens Loan Ledger; standalone window; install button hidden. |
| Offline | Visit while online; wait for Available offline. Create synthetic loan, disable network, reload same signed-in tab, view authorized cached loan; saving must be blocked. Sign out and confirm protected data is hidden. Restore network. |
| Data and privacy | Once signed in online, authorized server records persist across devices as permitted; verify cache contains only shell files, never exported loans. Export CSV and restore in test profile. |
| Update | Deploy a new version, return to first open app online, observe update-ready status; finish edits, close all Loan Ledger windows, reopen; new version loads with records retained. |
| Rollback | In staging restore compatible previous build; close all windows/reopen, confirm correct version and data retained. Never blindly roll back an incompatible storage schema. |
| Mobile & accessibility | Verify touch targets, keyboard focus, dismissal with Escape, small viewport, installed app layout. |
| Browser limitations | Unsupported native installation offers manual help/bookmark; no repeated prompt within same tab session; no forced platform dialog. |

## Automated local verification
From repo root, Node 22 recommended:
```sh
node --check public/app.js
node --check public/pwa.js
node --check public/sw.js
node --test tests/smoke.test.cjs
node prepare-pwa.cjs
python -m http.server 8080 --directory public
```
Open http://localhost:8080 for manual install/offline checks. The build writes the release hash in the working file; do not commit a generated hash (use the canonical dev-v1 marker in source). Use a test copy if possible.

Optional browser E2E script uses Playwright and Chromium in a temporary local server and synthetic data; no production data, no runtime dependencies. Run in an environment with Node and installed browser:
```sh
npm install --no-save --package-lock=false playwright
npx playwright install chromium
node tests/pwa.e2e.cjs
```
Or set CHROMIUM_PATH to an existing supported Chromium binary. Test is designed to cover mobile install help, offline authenticated snapshot and logout and a waiting worker upgrade; it does not prove native OS installation on every platform.

## Definitions of done
A passing static test suite is not sufficient to certify installation across devices. Complete browser/device matrix, offline/recovery, compatible update/rollback and the remaining LL-11 acceptance criteria before closing the overall hardening item.
