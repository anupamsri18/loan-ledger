# Loan Ledger

Mobile-friendly, local loan and interest management application. This repository is the existing styled prototype, packaged for static web hosting. It is a beta foundation, not the hardened MVP specified in the architecture documents.

## Stack

HTML5, CSS3, Vanilla JavaScript, browser IndexedDB. No runtime dependencies, backend, credentials or third-party services required. CI and the Netlify build gate use Node.js 22.

## Run locally

From the repository root:

```sh
python -m http.server 8080 --directory public
```

Open http://localhost:8080. Use synthetic records for testing.

## CI/CD — GitHub Actions + Netlify

The existing app is dependency-free and does not need bundling. Netlify runs the regression checks and generates the PWA shell release hash before publishing the static `public/` directory. GitHub Actions independently validates pushes and pull requests in UTC, Asia/Kolkata and America/New_York, with manual reruns available.

### Connect the existing site (one-time configuration)

1. In Netlify, select the existing Loan Ledger project, then Project configuration > Developer settings > Continuous deployment. Link `anupamsri18/loan-ledger` if not already linked, authorizing the Netlify GitHub app for this repo only.
2. Configure production branch as `main`; use the repo root as base directory and keep builds active. The tracked `netlify.toml` sets Node.js 22, the mandatory syntax and regression test command, and the publish directory `public`.
3. Enable Deploy Previews for pull requests if available on your project plan; do not enable automatic deployment of every feature branch unless needed. Verify site visibility independently (team-protected sites are not public).
4. Trigger a deploy, then inspect the deploy log for passing tests and verify the production deployment references the expected commit. Use synthetic data only until full production hardening is complete.

### Release flow

- Feature branch -> pull request -> GitHub Actions (three timezones) + Netlify Deploy Preview when enabled.
- Review CI, preview, and changes before merging. If repository settings permit, require pull requests and the three GitHub Actions checks on `main`.
- Merge/push to `main` -> Netlify automatically checks out the commit, executes the same syntax and regression tests, and publishes `public/` only if the build succeeds.
- A failing Netlify build must not replace the last successful deployment. Investigate logs, fix via PR, and deploy again. For rollback, use the previously successful deploy in Netlify, then reconcile the repository branch; review data/schema compatibility first.
- No Netlify access token or build-hook secret is required in GitHub for this native Git integration. GitHub Actions does not itself invoke the Netlify deploy API; the Netlify build gate prevents publication of a commit that fails its local checks. GitHub branch protection is a separate setting.

Local preflight (same command used by Netlify):

```sh
node --check public/app.js && node --check public/pwa.js && node --check public/sw.js && node --test tests/smoke.test.cjs && node prepare-pwa.cjs
```

This configuration does not change existing hosting visibility, guarantee deploy quotas, or certify the beta for real financial records.

## Current features

- Shared people directory: each person can lend and borrow, including reciprocal loans
- Explicit lender and borrower per loan, unique display loan number, independent outstanding balances
- Monthly or annual reducing balance simple interest
- Loan start date and payment dates
- Principal and interest repayments and transaction ledger
- Edit/delete, search, CSV export and import
- Installable PWA with offline app shell and browser-specific install help
- Browser-local storage; no cloud synchronization

## Architecture and MVP roadmap

- [High-Level Design](docs/HLD.md)
- [Low-Level Design](docs/LLD.md)
- [Prioritized action plan and release milestones](docs/ACTION_PLAN.md)
- [PWA installation and verification guide](docs/PWA.md)
- [Person relationships, IndexedDB schema and verification](docs/RELATIONSHIPS.md)

P0 before real-financial-data launch: correct date and money arithmetic, reject invalid/overpaid or future payments, safely render user/imported data (stored XSS prevention), validate backup imports, introduce immutable ledger and idempotency, data migration and backup/recovery, PWA offline support and end-to-end tests. Transactional IndexedDB, relationship validation and migration, and PWA shell support are implemented; remaining hardening and browser verification are still required. Existing financial edits/deletes can rewrite history. The source must not be advertised as secure, production-ready or fully offline installable.

## Data safety

Data stays in browser IndexedDB for that origin. The previous same-origin LocalStorage history is migrated once and retained unchanged; unknown lenders must be assigned explicitly. Export a v2 backup before changes or clearing browser data. Switching from a local file to a hosted URL does not automatically migrate it. Export backup from old app, use a synthetic/test import first, and verify all amounts independently. Browser storage can be cleared or lost. Do not commit borrower records or backups into GitHub. Do not use real borrower data in the beta.

## Checks

```sh
node --check public/app.js
node --test tests/smoke.test.cjs
```

Tests cover static packaging, calendar-month interest and repayments, annual rates, date edge cases, reciprocal loan relationships, migration conversion and backup round trips, not the full release criteria. GitHub Actions runs them on pushes and PRs, and Netlify runs them before publishing.
