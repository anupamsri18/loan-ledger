# Loan Ledger — implementation action plan

> **Feature 03 update:** [AUTH.md](AUTH.md) specifies the implemented Supabase Auth, PostgreSQL schema, server-enforced RBAC, migration, offline-cache and verification policy. It supersedes local-only architecture/storage assumptions below.

**Status:** Proposed backlog · **Baseline:** c51fec7 · **Owner:** Product/engineering owner  
**Scope:** Harden the existing mobile-first local ledger, then evolve to a cloud-enabled product.
See [HLD](HLD.md) and [LLD](LLD.md) for detailed designs. This backlog is not evidence of implementation or production readiness.

## 1. Baseline and decisions

The current beta uses HTML5, CSS3, vanilla JavaScript and transactional IndexedDB (migrated from LocalStorage); it has borrower details, monthly/yearly reducing-balance simple interest, repayment records, edit/delete, search and CSV import/export. The repository includes static hosting configuration and smoke-test CI. The production app is served from `public/` on Netlify; confirm deployment visibility, HTTPS and site ownership separately.

Keep the current UI and MVP stack: native ES modules, IndexedDB, Web APIs, a static HTTPS host/CDN, GitHub Actions, and dev-only testing tools. No framework migration, backend, payment gateway or paid infrastructure is required for the local MVP. The hosted app is publicly accessible once hosting access is configured; users' local records are not shared among devices.

**Priority:** P0 = launch blocker; P1 = post-MVP hardening/enhancement; P2 = cloud product; P3 = later expansion. Dependencies refer to work-item IDs. All items below are open unless explicitly validated. Estimates are illustrative for planning, not commitments.

## 2. Release milestones

| Milestone | Scope | Suggested delivery window | Exit gate |
|---|---|---|---|
| M0: Beta baseline | Repository, static hosting, smoke CI, architecture docs | Existing baseline | Public test URL accessible, synthetic data only |
| M1: Correctness foundation | LL-01–04 | Sprint 1 | Golden calculations and validation pass; safe financial writes specified |
| M2: Durable ledger | LL-05–09 | Sprint 2 | Migration, atomic payments, and recovery verified |
| M3: Local MVP | LL-10–15 | Sprints 3–4 | All P0 acceptance criteria and release gates met |
| M4: Enhanced offline product | LL-16–19 | After MVP | Feature-specific security and browser tests pass |
| M5: Connected product | LL-20–25 | After MVP adoption/design review | Tenant isolation, sync, load and DR tests pass |
| M6: Expansion | LL-26–28 | Demand-driven | Product, security and regulatory review |

Use 1–2 week sprints; re-estimate after inspecting code, agreeing financial policies, and testing target devices. No calendar launch date is implied.

## 3. P0 — production launch backlog

| ID | Work item | Deliverables / acceptance criteria | Depends on |
|---|---|---|---|
| LL-01 | Approve contract math and financial policies | Record ADR for reducing-balance simple interest, monthly calendar-anniversary/yearly 365-day basis, half-open dates, rounding, excess-interest credit, settlement, backdating and correction; decide optional due date and legacy compound handling; owner signs off. | — |
| LL-02 | Pure calculation engine and calendar | Integer paise/bps; BigInt rational accrual, round once; deterministic as-of date and ordered replay. Start/end calendar, read-only calculated elapsed/contract days, reject invalid ranges, support monthly/yearly rate, explain policy. Golden and edge cases pass. | LL-01 |
| LL-03 | Modularize front end | Preserve existing blue mobile UI; separate UI, application, domain, repositories, migration/backup; align LLD under public/; no runtime framework or secret in assets; smoke tests still pass. | LL-01 |
| LL-04 | Validation and safe rendering | Reject invalid amounts/precision, dates, overprincipal, unsafe inputs, future payments; render text safely; escape export formulas; strict import limits/schema; remove inline handlers and unsafe HTML; add CSP and security headers. Security tests pass. | LL-02,03 |
| LL-05 | IndexedDB persistence | Versioned stores and indexes for persons, loans, payments, meta; immutable events planned; optional derived summaries; UUIDs and atomic display sequence; surface quota/storage errors; no success until commit; test failed writes and multi-tab coordination. | LL-03 |
| LL-06 | Immutable transaction ledger | Atomic payment allocation, idempotency, expected-version conflict detection, chronological replay, reversal with reason, archive instead of financial hard delete. Lock contract fields after posting; reject invalid full history; show payment preview/receipt and balance. Tests cover retry, concurrent tabs and reversal. | LL-02,04,05 |
| LL-07 | Legacy import and migration | Read same-origin legacy stores; validated old CSV/APP_BACKUP_DATA and loanLedger_v1 conversion preview; preserve original backup, IDs mapping and contract semantics; flag ambiguous/compound records; reconcile record counts/balances at agreed date; atomic migration, source unchanged. | LL-04–06 |
| LL-08 | People, directed loans and lifecycle | Search by name/mobile; multiple loans per person as lender or borrower, purpose/notes, unique IDs; start/due date, as-of date, status active/settled/archived and overdue flag; no hidden credit or premature settlement; retain history. | LL-02,05,06 |
| LL-09 | Backup and disaster recovery | Versioned canonical JSON/checksum, strict schema and ledger validation; conflict/duplicate preview and explicit merge/replace; pre-import backup; atomic restore; quota/interrupted import tests; export reminder and origin/device-loss warning. Restore a representative backup in ≤15 min (target). | LL-04–07 |
| LL-10 | Dashboard and mobile UX | Outstanding principal, interest accrued/received/pending, excess credit, total payable, counts and as-of; summaries reconcile with replay. Search/filter, responsive layout, accessible labels/focus/touch targets, clear errors and loading states. | LL-06,08 |
| LL-11 | Installable offline PWA | Manifest, icons, service worker, versioned shell/static assets only, HTTPS; offline reload/save after first successful cache load; update prompt, wait for writes, coordinate tabs, migration/rollback strategy; test offline and upgrades. | LL-05,09,10 |
| LL-12 | Quality engineering and CI/CD | Unit, integration and mobile/desktop E2E suites; regression fixtures; lint/schema/security checks; PR gates, preview/staging deploy, artifact versioning, controlled release and rollback runbook. Confirm hosted production URL from separate unauthenticated browser. | LL-02–11 |
| LL-13 | Scale and reliability validation | Indexed queries/cursor pages, bounded rendering, summary cache with version/as-of invalidation, performance profiling; synthetic 10k loans/100k events; measure HLD targets on defined reference device; no full-ledger recalc on keystrokes. | LL-05,06,10 |
| LL-14 | Privacy, security and launch policy | No PII analytics or remote financial data; clear data-local limitations, export/delete controls and consent/retention/disclosure review; security threat model; review India/target-jurisdiction requirements with qualified counsel before public commercial launch. | LL-04,09,11 |
| LL-15 | Beta, operational readiness and launch | Synthetic-data beta, device matrix sign-off, no critical financial/data-loss/XSS bugs, backup/restore and rollback drill, uptime monitoring without PII, user guide/support and feedback path; owner approves release. | All P0 |

## 4. P1 — enhanced local product backlog

| ID | Work item | Acceptance criteria | Depends on |
|---|---|---|---|
| LL-16 | Reports, statements and CSV | Date-range/as-of reports, filters/sort/pagination, borrower/loan statements, CSV and print; every figure reconciles to ledger; revised historical statements marked. | LL-06,10 |
| LL-17 | App lock and encrypted backups | Optional PIN UI lock with clear limitations (not encryption/authentication); reviewed Web Crypto authenticated encryption, random salt/IV and safe passphrase KDF, documented no-passphrase recovery limitation; tamper/wrong-password tests; no plaintext secrets. | LL-09,14 |
| LL-18 | Due reminders | Explicit opt-in, due/overdue views and local notifications where supported; permission controls; do not promise background schedules on unsupported devices. | LL-08,11 |
| LL-19 | Receipts and sharing | Print/share receipts via supported device APIs, review content before sharing, no PII leak, reference event and distinguish revised receipt. | LL-06,16 |

## 5. P2 — scalable connected product backlog

Choose a modular monolith (proposed Python FastAPI or Node.js) and managed PostgreSQL rather than starting with microservices/Kubernetes. Keep client domain logic and repository boundaries to ease transition; server is authoritative for accepted financial events. Choose deployment platform and budgets by ADR after requirements and usage are known.

| ID | Work item | Acceptance criteria | Depends on |
|---|---|---|---|
| LL-20 | Cloud HLD/LLD and API contracts | Define identity, tenant, ledger, reporting, sync, worker modules; OpenAPI/version/error conventions and schema; architecture/threat model, capacity/cost estimates and migration ADR. | MVP release |
| LL-21 | Auth and tenant isolation | Managed OIDC, secure sessions, workspace membership/RBAC, authorization on every resource and action, tenant-scoped DB constraints, negative cross-tenant tests; rate limiting and secrets management. | LL-20 |
| LL-22 | Authoritative backend ledger | PostgreSQL transactions, immutable events, idempotency keys, optimistic versions, deterministic replay, unique tenant/event IDs; migration and reconciliation audit, contract/integration tests. | LL-20,21 |
| LL-23 | Cross-device sync | Durable local outbox/client UUIDs, cursor-based pulls, deduplication, retries/backoff, conflict UI, explicit import to signed-in workspace; concurrent/offline/reconnect tests preserve money invariants. No last-write-wins for transactions. | LL-22 |
| LL-24 | Notifications, jobs and statements | Transactional outbox and retriable workers, dedup/dead-letter handling, consent-based reminders; encrypted object storage for statements/backups and authorized downloads. | LL-21,22 |
| LL-25 | Cloud deployment and operations | IaC, CI/CD environments, TLS, least-privilege temporary credentials, secure config, redacted metrics/logs/traces, SLOs/alerts, DB PITR and restore drill, load/security tests, measured RPO/RTO and rollback plan. | LL-21–24 |

## 6. P3 — expansion (separate discovery and approval)

| ID | Work item | Acceptance criteria |
|---|---|---|
| LL-26 | Payment integration | Provider discovery, compliance/security assessment, hosted payment flow, signed webhooks, idempotent reconciliation and failure/refund tests; never store card secrets. No money movement until approved. |
| LL-27 | Delegated operations and analytics | Granular permissions, audit access, operational reports, tenant isolation and privacy controls; approve requirements before build. |
| LL-28 | Native apps and advanced loan products | Assess demand for native distribution, EMI, compound or variable rates, penalties, waivers and advanced reporting; independently specify and validate each policy; no silent conversion of historical loans. |

## 7. Test and release gates

- **Financial correctness:** 100% golden cases. ₹100,000 at 2% monthly for one calendar month = ₹2,000; ₹100,000 at 12% annual for 365 days = ₹12,000; with ₹20,000 principal + ₹2,000 interest paid on first anniversary, second anniversary payable = ₹81,600. Verify zero days, leap/year/month boundaries, as-of cutoff, rounding, reversals, backdating, credits and settlement.
- **Reliability:** atomic save/import, retries and duplicate submissions, concurrent tab version checks, interrupted imports, failure/quota injection, upgrade/restore with real browser IndexedDB.
- **Security:** XSS, formula injection, malicious backup/schema and limits, CSP, no secrets/borrower data committed; dependency and privacy checks.
- **Compatibility:** agreed Android Chrome, iOS Safari and desktop Chrome/Edge/Firefox matrix; responsive/accessibility checks, calendar picker, offline reload and update flows.
- **Performance (proposed HLD targets):** first usable view ≤2.5 s on agreed reference network/device; p95 list/search ≤250 ms and payment ≤500 ms at 10k loans/100k events synthetic data. These are targets, not measured results.
- **Recovery:** local RPO is last committed write while storage survives; catastrophic loss RPO is last usable exported backup. Restore RTO target ≤15 min; storage persistence is best-effort. Hosted shell availability target 99.9% monthly, provider-dependent.
- **Go/no-go:** all P0 closed with evidence, no critical calculation/data loss/security defects, tested migration/recovery and compatible rollback, privacy disclosures and supported-device sign-off. Keep synthetic data only until approval.

## 8. Repository and delivery workflow

1. Track items under stable LL IDs; create linked implementation issues/subtasks before starting work. Priority and milestone in title/body or labels; dependencies explicit.
2. Use a short-lived feature branch and PR per work item (e.g. `feature/ll-02-interest-engine`); include acceptance tests and ADR/design links. No borrower data, backup files or credentials in Git.
3. Required checks: static CI today, expand to unit/integration/E2E/security and preview deployment as LL-12; require review before production merge when repository settings permit.
4. Definition of done: acceptance evidence, passing tests, review, docs/recovery implications updated, staging verified; close item with PR/commit and test evidence.
5. Use stable production origin, version assets, document rollback and schema compatibility; never blindly roll back IndexedDB schema. Deploy documentation-only changes without changing application behavior.
6. Review release checklist and risk register each sprint; do not mark targets as achieved until measured.

## 9. Open decisions / risk register

| Risk / decision | Mitigation / owner action |
|---|---|
| Date basis, rounding, due date, interest prepayment, reversals | Product owner approval in LL-01 before coding migration or financial updates |
| Local browser storage eviction/device loss | Persistent storage request where supported, backups and restore drills; no guarantee of local data permanence |
| Legacy financial semantics and origin changes | Explicit conversion preview, retain source and reconcile; no unreviewed compound conversion |
| Public hosting access and free-tier limits | Test logged-out access, monitor availability, reassess host plan at demand; no remote data in MVP |
| Multi-tab writes, data corruption and rollback | Atomic operations, version checks, migration tests and recovery build |
| Regulatory/privacy scope | Qualified counsel review before commercial launch or payment initiation; MVP is a record keeper |
| Scope creep and premature distributed architecture | Keep P1–P3 out of MVP, choose cloud only after adoption and approved design |

**Next work:** LL-01 (policy ADR), LL-02/03 (domain engine and modularization), then LL-04/05. Do not enable production use with real financial records until the M3 gate is met.

**Calendar calculation update:** Monthly calendar anniversaries (including month-end clamping and partial-cycle proration) are implemented in the beta and covered by regression tests. The yearly basis remains 365 days. LL-01 and LL-02 remain open for complete policy sign-off, integer monetary arithmetic and other acceptance criteria. Saved monthly loan summaries use the new calculation; review before settlement.

**PWA update (LL-11 partial):** install manifest and icons, optional install dialog, offline shell service worker and build-generated release hashes implemented. See [PWA installation and verification guide](PWA.md). Full installed-device and recovery/upgrade matrix remains open; Storage and recovery hardening is not complete.


**Relationship feature (LL-05 / LL-08 partial):** shared person directory, directed loans, reciprocal relationships, independent balances, transactional IndexedDB and legacy migration implemented. See [schema, migration and acceptance tests](RELATIONSHIPS.md). Immutable ledger, large-ledger optimization, device recovery testing and multi-device sync remain separate work.
