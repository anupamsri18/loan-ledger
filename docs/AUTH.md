# Feature 03 — Authentication, RBAC and cloud data

**Status:** implemented beta; deployment and external email delivery must be verified. Supersedes the local-only persistence sections in the prior architecture. One dedicated organization, not a multi-tenant public lending platform.

## High-level architecture
```mermaid
flowchart LR
  Browser[Netlify responsive PWA] --> Auth[Supabase Auth]
  Browser -->|publishable key + user JWT| RPC[PostgREST restricted RPC]
  RPC --> Roles[Server-side active account & role checks]
  Roles --> PG[(PostgreSQL)]
  Browser -->|AES-GCM authorized snapshot| IDB[(IndexedDB offline cache)]
  Browser --> Cache[Service worker: static shell only]
  GH[GitHub Actions] --> Tests[JS tests + PostgreSQL authorization tests]
  Tests --> Deploy[Netlify build gate]
  Deploy --> Browser
```

## Identity and roles
```mermaid
erDiagram
 AUTH_USER ||--|| LL_PROFILE : identity
 LL_PERSON ||--o| LL_PROFILE : linked
 LL_PROFILE ||--o{ LL_USER_ROLE : grants
 LL_PERSON ||--o{ LL_LOAN : lends
 LL_PERSON ||--o{ LL_LOAN : borrows
 LL_LOAN ||--o{ LL_PAYMENT : contains
```
Identity is independent of a participant. A person can be both borrower and lender; roles are additive and verified by PostgreSQL on every RPC. Signup creates an inactive profile without roles, and email confirmation is mandatory. Admin reviews applicant identity, links one participant for borrower/lender roles, and grants roles. Admin access is organization-wide. Manager access is limited to borrower records explicitly selected by an admin in `ll_manager_borrowers`; managers cannot change these assignments.

| Operation | Admin | Manager | Lender | Borrower |
|---|---|---|---|---|
| Approve/disable users, assign roles and person | Yes (not own account) | No | No | No |
| All organization's financial records | Yes | Assigned borrower records only | No | No |
| Read loans/payments | All | Assigned borrowers' loans | Own lent | Own borrowed |
| Create person | Yes | No | Private contact | No |
| Edit persons | Yes | Assigned borrower records | No | No |
| Create/edit unposted loans | All | Assigned borrowers' loans | Own lender only | No |
| Add repayments | All | Assigned borrowers' loans | Own lent | Own borrowed |
| Edit/delete posted repayment | All | Assigned borrowers' loans | Own lent | Own borrowed |
| Delete unposted loans | Yes | Assigned borrowers' loans | No | No |
| Rewrite loan terms after a repayment | No | No | No | No |
| Export authorized data (online) | Yes | Yes | Own | Own |
| Import local/CSV records | Yes | No | No | No |

Lenders may select only participants already visible to them (linked self, their contacts and participants in authorized loans). Admins link users to people and select one or more borrower records for each manager; do not allow public self-linking. Borrowers and lenders can record, edit and delete repayments on their own loans. Managers have the same repayment controls only inside their assigned borrower scope. Deactivation immediately denies further online access.

## PostgreSQL schema (migrations 202701020001–202701020003)
| Table | Key / relationships | Notes |
|---|---|---|
| auth.users | UUID PK | Managed by Supabase Auth; passwords never stored by Loan Ledger |
| ll_profiles | user_id FK; unique person_id FK, nullable | email, active, created_at; personal link for borrower/lender roles |
| ll_manager_borrowers | manager_user_id + borrower_id PK | Admin-assigned borrower scope for managers |
| ll_user_roles | (user_id, role) PK | enum admin/manager/lender/borrower |
| ll_persons | text id PK | name, mobile, created_by |
| ll_loans | text id PK, lender_id + borrower_id FKs | server-allocated unique loan_number; NUMERIC amount/rate; dates |
| ll_payments | text id PK, loan_id FK | principal/interest NUMERIC, payment date, note; borrower, lender or scoped manager may maintain through app RPC |
| ll_private.payment_revisions | identity PK | private before/after JSONB snapshots for each repayment insert, edit and deletion |
| ll_revision | singleton PK | revision and server-owned loan counter |
| ll_audit | identity PK | actor, action, object_id, instant |
| ll_private.bootstrap_admin | email PK | operator-only verified email, one-time consumed_at |

Every exposed table has RLS and revoked anon/authenticated table grants; no direct table policies permit reads/writes. Public RPC functions are explicitly granted only to authenticated users. They use a pinned empty search path, explicit permissions and typed SQL, never dynamic SQL. Internal helper schema is not exposed. Supabase handles JWT validity; backend never trusts the role or user ID sent by the client. Indexes on lender, borrower and loan/payment date. A global revision lock serializes mutations and authorization changes, rejecting stale clients. This is intentionally simple for one small organization; use row-level versions, tenant membership, selective pagination and reviewed RLS policies before multi-tenant growth.

## Low-level interfaces
- `ll_context()`: authenticated self profile, roles and assigned manager borrower IDs, pending included.
- `ll_snapshot()`: only authorized people, loans and payments; revision and sequence. Single SQL statement.
- `ll_apply(expected_revision, changes)`: atomic typed patch; scoped role checks, amount/date/foreign-key constraints, repayment limit, private repayment before/after journal, audit records and version increment. Returns updated snapshot; failed writes do not persist. No blind retry.
- `ll_admin_users()`: admin-only list.
- `ll_admin_assign(target,enabled,person,roles,managed_borrowers)`: admin-only; own access cannot be changed. Staff must verify identity before linking or selecting borrower scope.
- Auth uses Supabase email/password APIs, confirmation/reset links, bearer access tokens and refresh token. Password is never in IndexedDB or logs. Tokens in tab-scoped sessionStorage; a new tab/session signs in again. Sign-out clears displayed records, session and cache key, attempts server logout. If offline sign-out cannot revoke server session, the local state still clears. Browser extensions/XSS/device owners are outside this offline cache protection.

## Offline storage and migration
- PostgreSQL is source of truth. After successful authentication, cache only scoped server snapshot in `loanLedgerCloudCache` IndexedDB, with AES-GCM, random IV, key associated with current session; no plaintext financial rows in new cache store. Manager-scope versioning makes pre-scope snapshots unavailable to the updated client. Key is tab-session scoped, so a closed tab cannot decrypt its old snapshot. No guarantee against an attacker who controls the browser/session. Offline read-only access lasts at most one hour from last sync and access-token expiration, whichever comes first; no offline registration, approval, writes or export. Permission changes made while disconnected take effect at the next online refresh; stale cached scope may remain visible until then. Static PWA shell is cached independently, never API responses.
- Legacy same-origin IndexedDB and LocalStorage are **not uploaded automatically**. Staff may explicitly export locally first, or choose Import saved local records and confirm cloud upload. Other staff can then see imported data. Use synthetic records first; original remains unchanged. New cloud server allocates new loan numbers; record IDs remain stable. Conflicting IDs/number or invalid overpayments abort. Legacy unassigned lender must be reviewed; posted terms cannot be edited (including legacy lender). Document that legacy data requiring reassignment must be fixed/exported in previous app before uploading. No automatic cross-device/browser import.
- If rollback needed, the previous local release will not see new cloud writes; retain exports. Do not delete database. Keep schema backward compatible, migration review separate from frontend release.

## Deployment runbook
1. On a new Supabase project, apply migrations `202701020001_auth_rbac.sql`, `202701020002_manager_borrower_scope.sql` and `202701020003_payment_edit_access.sql` in order. On an existing project with 0001 and 0002 already applied, apply only 0003. Do not rerun an applied migration. After 0002, admins must select borrower records for existing managers before those accounts can read or change loans. Record applied IDs.
2. Enable email/password signups and confirmation; set exact production Site URL and only trusted redirect URLs. Do NOT switch off confirmation to bypass email restrictions. Set password policy, abuse limits, and MFA for administrators before real-data rollout.
3. Operator privately inserts the approved verified admin email into `ll_private.bootstrap_admin(email)` before that person signs up. No public first-user-wins or client role assignment. Once confirmed, the email is consumed and Admin role is granted. If an existing verified user needs bootstrap, use a reviewed operator SQL transaction to link that user UUID; do not reset the consumed flag casually.
4. Netlify environment variables (build only needed): `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`. These are public identifiers baked into shell, never use service-role or secret keys. The production build fails if config is absent or invalid. Preview can be locked if not configured. Only those two deliberately public variables omitted from Netlify secret scanner; other secret scanning remains active.
5. Configure custom SMTP or Send Email hook for real external signup/password recovery. Supabase built-in SMTP is for testing, team addresses only and rate limited; do not promise public registration before SMTP and external email verification work. See https://supabase.com/docs/guides/auth/auth-smtp. Keep SMTP credentials in dashboard, not GitHub or the browser bundle.
6. CI: syntax, regression checks in UTC/Asia-Kolkata/America-New_York, real PostgreSQL service tests using a minimal Supabase auth fixture (not a full GoTrue integration). Netlify independently runs all JS tests and hashes shell assets including auth config. Production database migration is a separate reviewed operation, not applied on every push.
7. Before production signoff: run `supabase/rbac-tests.sql` on a clean dedicated test database/project; script creates fictional users/loans then rolls back. Run browser sign-up/verification/reset, multi-user role restrictions, offline reload/sign-out, PWA update, import review, access revocation, and restore tests. Use synthetic records only. Verify Netlify deploy commit & CI. Do not apply destructive SQL to live data.

## Verification matrix
| Test | Expected |
|---|---|
| Signup verified/unverified | No ledger access until active; known one-time Admin bootstrap only on verified email |
| Public API unauthenticated/role escalation | No table access; unauthorized RPC denied |
| Borrower and lender reciprocal | Dual roles are additive; unrelated person/loan inaccessible |
| Pending, scoped manager, inactive accounts | Pending and inactive deny snapshots; managers see and change only assigned borrowers; manager cannot grant roles or expand scope |
| Borrower repayment writes and unrelated writes | Own-loan repayment changes succeed; unrelated loans and non-repayment changes are denied |
| Concurrent writes, excess principal, posted terms | Transaction conflict or validation failure, no partial change |
| Offline and signout | Last authorized encrypted snapshot only until expiry; no writes; signout clears |
| New account/tab, cross-device | No previous session cache displayed; online server data follows role |
| Password reset and email confirmation | Exact allowlisted redirect, no raw tokens in logs; confirm with new password |
| Existing local records | Not auto-uploaded; export/explicit import and reconcile before use |
| CI | PostgreSQL semantics tested separately from JS; production deployment succeeds only with correct public config |

## Remaining production gates
Custom SMTP and real external delivery; private staging Supabase project separate from production (preview currently uses same public project config); full authenticated browser lifecycle tests; security review of session storage/implicit callback, MFA, CSP refactoring inline handlers, fixed-precision interest rounding policy, encrypted backup and point-in-time recovery, per-tenant isolation, concurrency/performance, deployment rollback schema strategy. No production data or payments until reviewed.
