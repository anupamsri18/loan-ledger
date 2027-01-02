# Loan Ledger

Mobile-friendly, local loan and interest management application. This repository is the existing styled prototype, packaged for static web hosting. It is a beta foundation, not the hardened MVP specified in the architecture documents.

## Stack

HTML5, CSS3, Vanilla JavaScript, browser LocalStorage. No dependencies, build commands, backend, credentials or third-party services required.

## Run locally

From the repository root:

```sh
python -m http.server 8080 --directory public
```

Open http://localhost:8080. Use synthetic records for testing.

## Deploy to Netlify

1. Use the existing GitHub repository (or fork it for a separate deployment). Never commit borrower records or backups.
2. In Netlify, import the Git repository and choose the `main` branch.
3. Leave build command empty, set publish directory to `public` (also specified in netlify.toml), and deploy.
4. Verify HTTPS, create a sample loan and payment, export CSV, and restore in a fresh browser profile. Use synthetic data only until production hardening is complete.

Alternative hosts: any HTTPS static host that serves the contents of `public/` at its root. For a manual Netlify deploy, upload the `public/` folder, not the entire repository.

## Current features

- Borrower and mobile details, unique display loan number
- Monthly or annual reducing balance simple interest
- Loan start date and payment dates
- Principal and interest repayments and transaction ledger
- Edit/delete, search, CSV export and import
- Browser-local storage; no cloud synchronization

## Architecture and MVP roadmap

- [High-Level Design](docs/HLD.md)
- [Low-Level Design](docs/LLD.md)
- [Prioritized action plan and release milestones](docs/ACTION_PLAN.md)

P0 before real-financial-data launch: correct date and money arithmetic, reject invalid/overpaid or future payments, safely render user/imported data (stored XSS prevention), validate backup imports, replace LocalStorage with transactional IndexedDB, introduce immutable ledger and idempotency, data migration and backup/recovery, PWA offline support and end-to-end tests. These are not implemented in the baseline. Existing financial edits/deletes can rewrite history. The source must not be advertised as secure, production-ready or fully offline installable.

## Data safety

Data stays in browser LocalStorage for that origin. Switching from a local file to a hosted URL does not automatically migrate it. Export backup from old app, use a synthetic/test import first, and verify all amounts independently. Browser storage can be cleared or lost. Do not commit borrower records or backups into GitHub. Do not use real borrower data in the beta.

## Checks

```sh
node --check public/app.js
node --test tests/smoke.test.cjs
```

The initial tests check static packaging and known simple-interest examples, not the full release criteria. GitHub Actions runs these checks on pushes and PRs.
