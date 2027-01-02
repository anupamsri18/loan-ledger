# Loan Ledger — High-Level Design (HLD)

> **Feature 03 update:** [AUTH.md](AUTH.md) specifies the implemented Supabase Auth, PostgreSQL schema, server-enforced RBAC, migration, offline-cache and verification policy. It supersedes local-only architecture/storage assumptions below.
**Version:** 1.0 | **Status:** Proposed architecture | **Date:** 24 December 2026

> **Relationship feature update:** one shared person entity, with distinct lender and borrower references per loan. A person can hold either or both roles. See [implemented IndexedDB schema and ER diagram](RELATIONSHIPS.md); planned hardening remains open.

## 1. Executive summary and scope

Loan Ledger is a mobile-first, offline-first, manual lending record keeper. Its initial audience is an individual or small business recording loans already made, interest accrual and repayments. MVP is not a payment processor, lending marketplace, underwriting engine, or credit bureau. It has no shared accounts or remote recovery by default. Public launch of a static PWA distributes software to independent users; each user's financial data stays in that browser profile/device unless they intentionally export it.

Baseline: the existing 857-line HTML/CSS/Vanilla JS Loan Manager and styled derivative use reducing-balance simple interest, monthly/yearly rate options, borrower name/mobile, payment ledger, edit/delete, search, localStorage, and CSV backup. Preserve the blue-gradient mobile card UI. Do not silently change existing contract math or migrate users' data from file URLs without an explicit backup/import workflow.

## 2. Feature roadmap

| Priority | Capability | Acceptance criterion |
|---|---|---|
| P0 | People directory, multiple loans per person in either role, purpose, optional mobile and notes | Unique IDs, duplicate warnings, searchable people |
| P0 | Calendar start, optional due/end date, read-only elapsed/contract days | Start/end valid; ongoing loans accrue through selected as-of date |
| P0 | Contract terms, monthly/yearly simple reducing-balance, explicit calculation policy | Clear rate basis, date rules and rounding; terms immutable after activity except effective-dated changes |
| P0 | Payment entry, interest/principal split, receipts, transaction ledger | Atomic entry, idempotency, exact currency amounts, correction by reversal |
| P0 | Outstanding, paid principal, interest accrued/received/pending, excess credit | Distinguish accrued from received; dashboard totals reconcile with ledger |
| P0 | Lifecycle and due tracking | Active, overdue flag, settled, archived; no financial hard-delete |
| P0 | IndexedDB, offline/installable PWA, backups and legacy migration | Offline after successful initial load; backup export/validated restore; failed writes visible |
| P0 | Input/security hardening and privacy | Text rendered safely; strict imported schema; no PII telemetry; clear local-data limitations |
| P1 | Statement printing, date-range reports, filter/sort/pagination and CSV | Reports as of a chosen date, consistent with ledger |
| P1 | UI lock and encrypted backups | Clear recovery policy; lock alone is not encryption or strong authentication |
| P1 | Local due reminders, receipts via device share capability | Opt-in reminders only when platform permits; no guaranteed background scheduling |
| P2 | Hosted accounts, cross-device sync, server-side reconciliation, role-based workspace, notifications | Requires authenticated backend, tenant isolation, recovery infrastructure |
| P3 | Payment provider integrations, delegated staff roles, native apps, advanced reporting | Separate product/security/compliance assessment before money movement |

Monthly interest uses original-start-date calendar anniversaries, clamped to month end if necessary, with partial cycles prorated by actual cycle days. Annual interest retains a 365-day basis. The beta recalculates saved monthly balances; see the LLD for policy and migration limitations.

For MVP exclude compounding, automatic EMI amortization, penalties and variable-rate contracts unless separately specified and validated. A due date is a contractual milestone, not an automatic stop to interest; default accrue until settlement under the agreed policy, with an explicit as-of/settlement date.

## 3. Architecture context and components

```mermaid
flowchart TD
  U[User on phone or desktop] --> PWA[Installed or browser PWA]
  H[Static HTTPS hosting / CDN] -->|Versioned assets| PWA
  PWA --> UI[Responsive views and controllers]
  UI --> APP[Application use cases]
  APP --> D[Pure domain engine: money, dates, ledger, policies]
  APP --> R[Repository interfaces]
  R --> IDB[(IndexedDB: persons, loans, payments, meta)]
  PWA --> SW[Service worker + versioned Cache Storage]
  APP --> B[Backup / restore + export]
  B --> F[User-controlled backup file]
```

The CDN serves only assets, not borrowers or balances. IndexedDB persists domain records, Cache Storage stores application assets only, and service worker handles an offline shell and controlled upgrade. A repository interface isolates the storage mechanism; domain functions remain independent of UI and storage. Use standard JS modules; no framework is necessary. Serve the production app over HTTPS on one stable origin. An optional single-file distribution can remain for private use, but full offline PWA install/upgrade requires hosted assets and browser support.

## 4. Critical non-functional requirements (proposed acceptance targets, not measured)

| Requirement | Target / approach |
|---|---|
| Correctness | 100% pass on deterministic ledger golden cases; no silent rounding drift or negative outstanding principal |
| Performance | First usable screen <= 2.5 s on representative mid-range mobile with agreed network; offline shell fast; p95 list/search <= 250 ms, payment <= 500 ms at 10k loans / 100k events synthetic dataset on reference device |
| Reliability | Atomic financial transactions; show successful save only after transaction commit; safe retry and duplicate detection |
| Availability | Static delivery target 99.9% monthly for hosted shell (provider-dependent); installed offline use unaffected by host outage after cache populated |
| Durability | Best-effort persistent storage request and quota checks; browser eviction, clearing data, lost device remain risks; backup prompt after changes and periodic reminder |
| Recovery | Local RPO = last successfully committed write while storage survives; catastrophic device loss RPO = last usable exported backup; RTO target <= 15 min for tested restore with a backup |
| Accessibility | Labels, keyboard support, focus management, contrast, readable text and touch targets; test mobile/desktop |
| Privacy | No third-party analytics or personal data sent to host; avoid PII logs; explicit data deletion/export controls |
| Observability | Local non-PII diagnostics; hosting uptime/error monitoring; optional explicitly consented anonymized crash reporting later |
| Security | HTTPS; strict CSP; no inline event handlers, eval, or unsafe user HTML; strict dependency/CI and schema checks |

Static hosting is horizontally scalable for app delivery; local processing capacity depends on each device. Large ledgers need IndexedDB indexes, bounded cursor pages, selective reads and background computation; avoid recalculating every record at each keystroke. Do not advertise guaranteed permanence of browser storage or cross-device sync in MVP.

## 5. Security and data integrity

Threats: malicious CSV/JSON backup, stored XSS, accidental delete, concurrent tabs, duplicate submission, local device access, lost device, unsafe app updates, browser quota failure. Mitigate using schema allowlists and size limits; textContent and DOM construction; CSV formula neutralization; atomic read-check-write of loan version and events; immutable event history with reversal; confirmation and preview before restore; supported browsers and migration tests; no destructive migration without backup. An optional PIN is only a UI screen lock unless tied to a secure encryption design. Export files contain financial PII; encrypted backup and a recoverable user-controlled passphrase are preferred. Do not include secret keys in JavaScript. Local storage is not tamper-proof and a checksum detects corruption, not malicious modification.

Before public/commercial rollout, validate privacy, consent/retention/disclosure requirements and lending/interest rules with qualified local counsel. This architecture assumes record keeping only, not actual loan origination or collection.

## 6. Deployment and release strategy

Git repo -> lint/static checks -> pure calculation and schema unit tests -> IndexedDB integration + migration tests -> Playwright mobile/desktop offline + upgrade tests -> build/version static assets -> staging -> manual sign-off -> production CDN over HTTPS. Use immutable hashed assets and revalidated HTML/service-worker entry point. Precache complete new release before activation; preserve old release while tabs active; prompt user to reload after writes; backup before incompatible DB migration; retain older assets and a recovery build. Never roll back a DB schema blindly. Treat browser storage errors and malformed backups as visible, recoverable failures.

## 7. Future scale: phase 2 architecture (not MVP)

```mermaid
flowchart TD
  C[PWA: local read model + outbox] -->|HTTPS / authenticated API| A[API gateway / rate limiting]
  A --> M[Modular monolith: Node.js or FastAPI]
  A --> I[Managed identity / OIDC]
  M --> DB[(PostgreSQL: tenant scoped loans, immutable ledger)]
  M --> O[Transactional outbox]
  O --> W[Background workers / scheduler]
  W --> N[Consent-based notifications]
  M --> S[Encrypted object storage: statements and backups]
  M --> T[Metrics, traces, logs without PII]
```

Use PostgreSQL transactions and tenant-scoped constraints; API authorization on every request; versioning/If-Match, idempotency keys, server-authoritative transactions, retry/backoff, and cursor-based sync. Client outbox with client UUIDs and durable acknowledgement; dedup by tenant + event ID; conflicts must be surfaced, not silently last-write-wins on money. Recompute summaries from accepted canonical events. Add DB backups, point-in-time recovery, encryption, and load tests. Initial modular monolith is preferable to microservices and Kubernetes until actual scale requires them. Separate identity, ledger, notifications, reporting by interfaces, then split only if justified.

## 8. Delivery and go/no-go

Sprint 1: fix interest and date policy, data validation, immutable ledger, migration fixtures. Sprint 2: modular UI, IndexedDB, person relationship model and dashboard, backup/restore. Sprint 3: PWA, reports, security hardening, accessibility, performance and browser tests. Sprint 4: beta with synthetic records and informed users; resolve defects, test recovery/upgrade, production rollout and feedback. Estimates depend on team and agreed scope.

Go/no-go: no critical financial calculation, corruption, data loss, or XSS defect; all migration and recovery tests pass; clear backup warnings; verified deployment rollback; supported-device matrix passed; privacy disclosures approved. This is a proposed design, not an audit or evidence that the current HTML meets any target.
