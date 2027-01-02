# People and directed loan relationships

> **Feature 03 update:** [AUTH.md](AUTH.md) specifies the implemented Supabase Auth, PostgreSQL schema, server-enforced RBAC, migration, offline-cache and verification policy. It supersedes local-only architecture/storage assumptions below.

**Feature 02 — MVP implementation and verification** | 2 January 2027

## Business rule

A person is not permanently a borrower or lender. A loan establishes the roles between two people for that particular contract. The same person can lend to many people and borrow from any other person simultaneously, including borrowing from someone they previously lent to. Reciprocal and circular relationships are valid; self-loans are rejected. Multiple loans between the same pair are valid and remain independent contracts. Do not automatically net, merge or cancel reciprocal balances.

## Relationship sketch

```mermaid
erDiagram
    PERSON ||--o{ LOAN : "lends (lenderId)"
    PERSON ||--o{ LOAN : "borrows (borrowerId)"
    LOAN ||--o{ PAYMENT : "has"
    PERSON {
        string id PK
        string name
        string mobile
    }
    LOAN {
        string id PK
        string loanNumber UK
        string lenderId FK
        string borrowerId FK
        number amount
        number rate
        string rateType
        string startDate
        number createdAt
    }
    PAYMENT {
        string id PK
        string loanId FK
        string date
        number principalPaid
        number interestPaid
        string note
    }
```

Example (independent contracts; arrows point lender to borrower):

```mermaid
flowchart LR
    A[Anupam] -->|Loan 1: ₹10000| B[Rahul]
    B -->|Loan 2: ₹5000| A
    B -->|Loan 3: ₹2000| C[Priya]
    C -->|Loan 4: ₹1000| A
```

Rahul is both a borrower (loan 1) and a lender (loans 2 and 3). His outstanding lent and borrowed principal are shown separately. Each loan has its own rate, anniversary start date, repayment history and interest calculation.

## IndexedDB schema — implemented

Database: `loanLedgerRelationships`, version **1**. All stores are per browser origin. There is no separate borrowers or lenders table. IDs are stable strings (UUID for new records, deterministic IDs for migrated loans and payments). Mobile is optional. Identical normalized name and mobile are treated as an existing person by the UI; people with the same name can be distinguished by mobile.

| Object store | Primary key | Fields | Secondary indexes |
|---|---|---|---|
| persons | id | id, name, mobile | name, mobile |
| loans | id | id, loanNumber, lenderId, borrowerId, amount, rate, rateType (month/year), startDate, createdAt | lenderId, borrowerId, [lenderId, borrowerId], loanNumber (unique) |
| payments | id | id, loanId, date, principalPaid, interestPaid, note | loanId, [loanId, date] |
| meta | key | key, value | — |

`meta.counter` allocates display loan numbers in the same write transaction; `legacyMigrated` records successful migration. IndexedDB does not enforce foreign keys natively; application validation checks referenced people, distinct parties, unique IDs and loan numbers, and payment-to-loan references before transaction commit.

## Storage and consistency flow

1. Add or select people in a shared directory. The person ID is reused for every loan.
2. Select one lender and one different borrower; enter amount, rate period and start date.
3. A read/write transaction reads the current stores, checks invariants, allocates the display number, and writes only changed records. A success message is shown only after transaction commit.
4. Repayments are tied to exactly one loan. Editing financial terms/parties is restricted after payments, except allocating a previously unknown legacy lender. Loan deletion is an explicit destructive action and deletes its payment records in the same transaction.
5. Use person filters and direction (lent/borrowed) to navigate loans. Outstanding principal is computed per contract as of today, without netting the two roles.

## Migration, backup and rollback

- On first launch at the **same origin**, read the previous `loanTrackerHistoryUI` LocalStorage history and counter. Reuse people by normalized name and exact mobile; convert loans and nested payments into separate stores.
- Prior records do not identify the lender. Assign them to **Unassigned legacy lender** until the user selects the real person in Edit Details. Do not assume the lender is the app owner. Legacy history is never silently recalculated into new stored payment values.
- Original LocalStorage remains intact. A migration error aborts the IndexedDB transaction; the migration marker is not written. Export from the legacy app before upgrading. A separate browser, profile, device, origin or old file URL needs export/import.
- CSV v2 includes a full relationship backup snapshot (including unlinked people and repayments). Import merges by stable ID; conflicting values or duplicate loan numbers abort the whole write. Legacy CSV import is supported; review the placeholder lender and verify amounts after import.
- Backups contain private, unencrypted financial information: keep them secure and outside Git. A rollback to the old LocalStorage build will not see new IndexedDB writes; export the current backup first. Do not delete either data store during rollback.
- Browser clearing, private mode and storage pressure may remove records. No cloud backup, account synchronization or server-side database is part of this MVP.

## Verification checklist

| Case | Expected |
|---|---|
| Create people A, B and C | One record per person; dropdowns share the same directory |
| A lends B, B lends A, B lends C, C lends A | Four separate loans, no duplicate person records |
| Create a second A-to-B loan | Both loans retained, unique display numbers |
| Select A as lender and borrower | Rejected without a saved loan |
| Filter A by Lent, then Borrowed | Correct direction and separate amounts |
| Record payment on A-to-B | Only selected loan balance changes |
| Reload, restart installed PWA, go offline | Records retained on same origin/profile; shell works after first successful cache |
| Export v2 and restore on a clean test origin | Persons, directions, loan and payment IDs preserved |
| Import conflicting ID or orphan payment | No partial data written; error visible |
| Upgrade from legacy LocalStorage | Old records preserved; unassigned lender clearly identified |
| Failed write/quota, concurrent tabs | No false success; verify rollback and refresh on focus |
| Deployment | Verify GitHub checks, Netlify preview, production commit and PWA update |

Automated domain regression: `node --test tests/smoke.test.cjs`. Browser integration and install/offline verification: see [PWA guide](PWA.md) and `tests/pwa.e2e.cjs`. Do not claim an unchecked device/browser case passed.

## Architecture evolution

Keep the current static HTML/CSS/JS stack and existing anniversary interest logic. The current repository loads local records for validation and rendering; indexes enable future selective queries and cursor pagination. Large ledgers, transactional failure injection, immutable events, integer-paise storage, authorization, encrypted backups and multi-device sync remain future work. A later backend can map persons/loans/payments to relational tables with actual foreign keys and tenant ownership, without changing the direction model.
