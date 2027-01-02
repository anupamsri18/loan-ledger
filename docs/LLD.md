# Loan Ledger — Low-Level Design (LLD)

> **Feature 03 update:** [AUTH.md](AUTH.md) specifies the implemented Supabase Auth, PostgreSQL schema, server-enforced RBAC, migration, offline-cache and verification policy. It supersedes local-only architecture/storage assumptions below.
**Version:** 1.0 | **Status:** Proposed MVP design | **Date:** 24 December 2026

> **Implementation update:** [RELATIONSHIPS.md](RELATIONSHIPS.md) is the authoritative current IndexedDB schema and migration guide. The event-ledger and paise-based design below describes planned hardening, not the currently deployed storage format.

## 1. Implementation architecture

Use existing HTML/CSS/Vanilla JS with ES modules and no runtime UI framework. Keep domain calculation independent of DOM/browser state; application services perform validation and orchestrate persistence; repositories provide async storage operations. Use integer paise for stored money, basis points for percentage (1 bps = 0.01 percentage points), deterministic day-based accrual, immutable events. Use pure functions and injected as-of dates. All dates are local calendar-date strings YYYY-MM-DD, converted to UTC *day numbers* for arithmetic (not timestamps). createdAt uses UTC ISO instant. INR only for MVP.

```text
loan-ledger/
  index.html
  manifest.webmanifest
  sw.js
  assets/icons/
  css/{base,components,responsive}.css
  src/
    app.js
    ui/{dashboard,loan-form,loan-list,ledger,payment-modal,backup}.js
    application/{person-service,loan-service,payment-service,report-service,backup-service}.js
    domain/{money,calendar,interest-engine,ledger,validation,errors}.js
    data/{db,person-repository,loan-repository,event-repository,meta-repository,migrations}.js
    infra/{legacy-import,csv,json-backup,diagnostics}.js
  tests/{unit,integration,e2e,fixtures}/
```

## 2. Data schema (IndexedDB v1)

IDs are crypto.randomUUID() on supported secure contexts. Human-friendly loanNumber is a display-only local sequence allocated atomically; record identity is UUID. User/device ownership implicit in local browser for MVP. Future server adds tenant_id. All integer values must be safe integers, with configured product limits. No floating-point currency.

| Store | Primary key | Fields (representative) | Indexes |
|---|---|---|---|
| persons | id | name, normalizedName, mobile, purpose/notes (optional), createdAt, updatedAt, archivedAt | normalizedName, mobile (non-unique) |
| loans | id | lenderId, borrowerId, loanNumber, purpose, principalPaise, rateBps, ratePeriod MONTH/YEAR, startDate, dueDate nullable, dayBasis, calcVersion, currency INR, status, version, createdAt, updatedAt | lenderId, borrowerId, unique loanNumber, status, dueDate, updatedAt |
| events | id | loanId, type, effectiveDate, sequence, principalPaise, interestPaise, note, reversalOf nullable, rateBps/newPeriod if RATE_CHANGE, createdAt, idempotencyKey | [loanId,effectiveDate,sequence], unique [loanId,idempotencyKey], reversalOf |
| meta | key | schemaVersion, nextLoanNumber, backup timestamp, installId, migrated-source fingerprint | key |
| summaries (optional derived cache) | loanId | loanVersion, asOfDate, principal, accrued, paid, due, credit | updatedAt |

Disbursement uses the original loan principal and terms exactly once (loan row acts as origination; do not also apply an opening event). Event types PAYMENT, REVERSAL, RATE_CHANGE (optional later), WAIVER (optional later), SETTLEMENT/REOPEN audit events. MVP payment must be split expressly; excess interest is a credit, never silently applied to principal. Keep financial fields locked once posted; correction of wrong amount/start/rate requires reviewed reversal/recreation or explicit effective-dated adjustment, not historical rewrite. Archive closed loans. Reopening requires explicit audit event. Overdue is a derived flag when dueDate < asOfDate and outstanding > 0.

```mermaid
erDiagram
  PERSON ||--o{ LOAN : lends
  PERSON ||--o{ LOAN : borrows
  LOAN ||--o{ EVENT : records
  LOAN ||--o| SUMMARY : derives
```

## 3. Calculation policy (must be approved before launch)

Updated monthly policy: reducing-balance simple interest uses anniversaries anchored to the original loan start date; each completed cycle is exactly one month. If the target month lacks the original date, use its last day, then return to the original date in subsequent months. Partial cycles accrue elapsed calendar days divided by actual cycle days. The 365-day yearly basis remains unchanged. Payments do not reset the anniversary. This is not compounding or EMI amortization. Use half-open intervals [start, end), no interest on same date, no future payment included as of today. Payment effective date reduces principal for following accrual interval starting on that date. Sort by effectiveDate then stable sequence, and use a deterministic asOfDate; elapsed days = dayNumber(asOf) - dayNumber(start), clamped at zero. Optional dueDate produces read-only contract duration and overdue flag, not automatic accrual cutoff. Settlement stops accrual once principal reaches zero; outstanding unpaid interest remains due without interest-on-interest. Backdated entry requires replay and confirmation; prevent future payments and payment before start. The beta applies the requested calendar-month policy to saved monthly loans too, without rewriting stored principal/payment records. Notify users and review recalculated balances against original agreements before settlement; preserve original backup and calculation policy in the hardened migration.

Money:
- principal = initial principal minus net principal payments.
- exact interval interest in paise = principalPaise × rateBps × days / (10,000 × actual anniversary-cycle days for monthly, or 10,000 × 365 for yearly). Split intervals at anniversary boundaries or subtract cumulative calendar-month units.
- Sum intervals exactly with BigInt rational arithmetic; use common denominator 10,000 × lcm(28,29,30,31,365) or reduce rational terms. Round final cumulative accrued amount half-up to nearest paise, not each segment; specify half-up behavior and verify tests. Use integer division and safe conversion at boundary; no BigInt directly in JSON. If statement cutoffs need posted interest, define posting/rounding policy explicitly before adding.
- netInterestPaid = sum payment interest minus reversed interest; pending = max(0, accrued - paid); credit = max(0, paid - accrued).
- total payable = outstandingPrincipal + pending (credit reported separately; no automatic offset); net settlement amount if explicitly authorized can apply credit via separate audited allocation/adjustment. Do not hide excess payments.
- Rate annual equivalent is nominal (monthly × 12); not an APR disclosure.

Example: ₹100,000 at 2% monthly; first monthly anniversary principal payment ₹20,000 and interest payment ₹2,000; at the second anniversary accrued = ₹2,000 + ₹1,600 = ₹3,600, paid = ₹2,000, pending ₹1,600, outstanding principal ₹80,000, total payable ₹81,600.

Replay pseudocode:
```text
summary(loan, events, asOf):
  assert date and contract valid
  if asOf < start: return not-started result
  P = initialPaise; exactAccrued = rational(0)
  last = start; rate = original rate; netInterestPaid = 0
  for event in chronological stable order, effectiveDate <= asOf:
    accrue(P, rate, days(last,event.date)) into exactAccrued
    apply event principal/interest deltas and any rate changes
    assert P >= 0; assert event invariants
    last = event.date
  accrue(P, rate, days(last,asOf))
  accrued = roundHalfUp(exactAccrued)
  return balance, accrued, paid, pending, credit, payable
```

Reversal is a compensating audited event effective on the original event date for a correction; its createdAt is the actual correction timestamp. Restore replay must support this deterministic order (original then reversal). For a genuine returned payment, use separate effective-date semantics when supported. A correction can make intervening historical statements differ; mark revised reports and preserve old exported receipts/ledger events. Reject reversals which invalidate other ledger events; review a corrective plan instead.

## 4. Application service interfaces

```text
PersonService.create({name,mobile?,notes?}) -> Person
LoanService.create({borrowerId,amountPaise,rateBps,ratePeriod,startDate,dueDate?,purpose?}, requestId) -> Loan
LoanService.updateMetadata(loanId, patch, expectedVersion) -> Loan
LoanService.summary(loanId, asOfDate) -> LoanSummary
LoanService.list({query,status,cursor,limit,asOfDate}) -> Page
PaymentService.preview(loanId, draft, asOfDate) -> BeforeAfter
PaymentService.record(loanId, draft, requestId, expectedVersion) -> Receipt
PaymentService.reverse(loanId, eventId, reason, requestId, expectedVersion) -> Receipt
LoanService.settle(loanId, expectedVersion, requestId) -> Loan
BackupService.exportJSON() -> Blob
BackupService.previewImport(file) -> ValidationAndConflictReport
BackupService.restore(validatedSnapshot, mode) -> RestoreResult
ReportService.exportCSV(filter, asOfDate) -> Blob
```

All return promises; domain engine synchronous/pure. Repository methods support atomic read-write transaction scope across stores. Error codes VALIDATION, NOT_FOUND, CONFLICT, DUPLICATE, QUOTA_EXCEEDED, STORAGE_UNAVAILABLE, UNSUPPORTED_SCHEMA, CORRUPT_BACKUP. UI shows actionable errors and retains unsaved inputs. Avoid async unrelated network requests inside an IndexedDB transaction.

## 5. Payment write sequence and concurrency

```mermaid
sequenceDiagram
  participant U as User
  participant UI as Payment modal
  participant S as Payment service
  participant DB as IndexedDB transaction
  U->>UI: Select date, principal, interest
  UI->>S: Preview draft
  S-->>UI: Before/after balance
  U->>UI: Confirm
  UI->>S: record(requestId, expectedVersion)
  S->>DB: Begin read-write across loans and events
  DB-->>S: Loan, events, version, existing key
  S->>S: Validate and replay proposed history
  S->>DB: Insert event + bump version + invalidate summary
  DB-->>S: Transaction committed
  S-->>UI: Receipt and updated summary
  UI-->>U: Success
```

Duplicate request with same payload returns prior receipt; reused key with different payload -> conflict. Disable repeated submit while pending; after aborted/quota error no success is shown, retry uses same key. Re-read loan and check expected version inside write transaction; handle multi-tab conflicts by refresh/preview. BroadcastChannel can notify other tabs (not correctness mechanism). Set explicit input bounds and reject NaN, Infinity, negative, invalid precision, both-zero payment, overprincipal, invalid timestamps, invalid import IDs. Validate the entire proposed history including subsequent events; never allow negative principal. Overinterest needs explicit acknowledgement or reject by agreed policy. Store receipt ID, payment date, allocation, remaining balance and optional note; regenerated historical receipts are marked revised if affected by corrections.

## 6. UI specifications

- Dashboard: total principal lent, current principal outstanding, total interest accrued, actually received, pending, excess credit, total payable, active/overdue/settled counts, as-of date.
- Borrowers: search normalized name/mobile; borrower detail lists all loans; optional contacts kept local.
- New loan: borrower, purpose, positive amount, rate, period, start calendar, optional due/end calendar, read-only elapsed/contract days; live estimated interest for selected date; explain day basis.
- Loan details: current summary, due date, monthly estimate (not EMI), original terms, payment timeline, statements, add payment, correction and archive with confirmations.
- Ledger: date and type filters, reverse transaction with reason, receipts, history; no destructive delete of posted financial events.
- Backup: last successful export date (not proof of durable storage), local-data warning, preview counts/conflicts/compatibility, explicit merge or replace, pre-import export.
- Mobile layout: reuse blue gradient header, cards and responsive form, bottom navigation Dashboard / Loans / Borrowers / Settings; readable touch targets, modal focus, keyboard navigation and screen-reader status.

## 7. Backup and migration

Canonical JSON envelope {format, schemaVersion, exportedAt, appVersion, payload:{persons,loans,events,meta}, checksum}. Checksum over canonical serialized payload using SHA-256 only detects accidental corruption; encrypted backup option uses reviewed Web Crypto authenticated encryption with random salt/IV and passphrase-derived key; no promise of recovery without passphrase. CSV is a reporting format, quote cells, escape spreadsheet formulas and use a proper parser for legacy CSV. Never execute imported code or render raw HTML. Limit file size/count, validate types, ranges, referential integrity, unique IDs, policy and all ledger histories before any commit. Preview duplicates and conflicts; merge by UUID, do not overwrite money records silently, and offer explicit review/skip. Replace only after explicit confirmation, pre-import backup and atomic transaction. A quota failure aborts import.

Legacy migration: read old loanTrackerHistoryUI and loanTrackerCounter from the same origin if available; otherwise guide user to export previous app CSV containing APP_BACKUP_DATA and import it. Decode JSON with strict schema; map old numeric IDs to new UUIDs with deterministic stored legacy mapping, avoid merging unrelated same-number loans, validate phone/name and amounts, preserve raw legacy backup, translate payments to events, lock agreed legacy rate/day-count basis. If encountering old loanLedger_v1 calculator-only records, show a separate conversion preview because those records have different duration/compound semantics. Do not treat compound data as simple interest. Mark invalid or ambiguous rows for review; no silent acceptance or loss. Reconcile totals and count with old app at agreed as-of date. Commit new stores and migration marker atomically; retain source untouched until verified. Existing file:// and hosted origins cannot generally access each other's storage.

## 8. Offline and application upgrade

Service worker caches shell/static assets only; no financial data in Cache Storage. Precache versioned release and use navigation fallback for offline. First launch requires connectivity and successful cache population; install and background behavior depend on browser. After new worker installs, show update prompt, wait until writes complete; coordinate open clients, test old tabs, avoid breaking incompatible schemas. Versioned IDB upgrade transaction; migrations idempotent, old tabs prompted to close on versionchange. On quota/storage failure show backup/export options if readable. Request persistent storage where supported; no guarantee. For legacy HTML release keep separate file and import flow.

## 9. Validation/test plan and release blockers

| Test | Expected |
|---|---|
| Same-day start/as-of | 0 interest |
| One calendar month ₹1 lakh at 2% monthly | ₹2,000 |
| 365 days ₹1 lakh at 12% annual | ₹12,000 |
| Partial principal repayment example above | ₹81,600 payable |
| Leap date, month boundary, time zone and DST | Exact integer calendar-day difference |
| As-of before start / future payment | Not started / rejected |
| Duplicate click or retry | Exactly one financial event |
| Concurrent tabs add payment | One accepted or conflict/reload; no lost update |
| Overpayment principal / negative values | Rejected |
| Backdated transaction | Replay valid full timeline or reject |
| Excess interest | Separate credit with explicit policy |
| Zero principal, unpaid interest | No additional principal interest; unpaid interest still due |
| Fully repaid loan | Settle only if due=0 and credit resolved |
| Reverse payment | Auditable compensating entry; reconciled history |
| Imported malicious HTML, formula, invalid JSON | No execution; safe export or rejection |
| Backup restore, interrupted import, quota failure | Atomic; previous records intact |
| Offline reload and upgrade/rollback | Shell available after precache; prior records survive compatible releases |
| Synthetic 10k loans / 100k events | Measure p95 against HLD targets, use pagination and cached summaries |

Unit tests: monetary arithmetic and dates, interest/replay, schema validators, lifecycle. Integration: real IndexedDB or test adapter with browser parity checks, migration, transactions and idempotency. E2E: mobile Android Chrome, iOS Safari, desktop Chrome/Edge/Firefox as agreed; offline, reload, backup, import, tab conflict, install/update. Security: CSP, XSS, malformed backups, CSV formulas, dependency audit and privacy review. Production gate requires no data-loss/financial correctness-critical defects, verified backup restore and migration, passed target device tests.

## 10. Decisions and open questions

Calendar-anniversary monthly counting is owner-requested; partial-cycle proration and month-end clamping are implementation assumptions. Verify the calculation basis against actual loan agreements; full money precision and migration controls remain planned. Decide whether due date is optional, whether to permit interest prepayments, correction vs write-off/waiver, whether any compound contracts must be supported, retention policy, supported device/browser matrix, export encryption/passphrase recovery and launch jurisdiction. This specification is not an implemented upgrade, measured performance result, or legal/compliance certification.
