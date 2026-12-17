# ADR-0001: Immutable Kernel & Double-Entry General Ledger

- **Version:** 1.0.0
- **Status:** Accepted
- **Date:** 2026-12-17
- **Scope:** `@tenon/kernel`
- **Supersedes:** None

## Context

Enterprise Resource Planning (ERP) systems fail catastrophically when financial accounting, authorization, or audit trails are duplicated across vertical feature modules or UI clients. As AI agents generate and iterate on vertical ERP modules rapidly, financial and access-control invariants cannot rely on module-level discipline.

## Decision

All mission-critical ERP invariants live exclusively inside a small, immutable kernel package (`@tenon/kernel`):

1. **Double-Entry General Ledger (`accounts`, `journal_entries`, `journal_lines`):**
   - Monetary amounts are stored strictly as safe integer minor units (`amount_cents BIGINT CHECK (amount_cents > 0)`), eliminating IEEE-754 floating-point drift.
   - Every journal entry requires at least two lines, active accounts in the Chart of Accounts, and `SUM(debits) === SUM(credits)` verified before persistence.
2. **Fiscal Period Locks (`fiscal_periods`):**
   - Ledger-posting transitions resolve the posting date against `fiscal_periods` inside the same database transaction and abort with `PeriodLockedError` (HTTP `423`) if the period is `locked` or `closed`.
3. **Strict RBAC (`rbac.ts`):**
   - Every create, update, read, and state transition checks actor role membership against the module manifest before touching persisted state, throwing `RbacError` (HTTP `403`).
4. **Atomic State-Machine Runner (`executeTransition`):**
   - State validation, guard evaluation, ledger posting, optimistic version increment, and append-only `audit_logs` insertion run inside a single PostgreSQL transaction. Any failure rolls back the entire transition atomically.
5. **Generic HTTP Surface (`createKernelApp`):**
   - A single Hono router exposes CRUD, transitions, trial balance, journal entries, and period management for all registered manifests—vertical modules write zero backend route handlers.

## Consequences

- Vertical modules cannot corrupt the ledger, bypass RBAC, or mutate terminal records.
- Any modification to `@tenon/kernel` requires an ADR update and full verification harness sign-off.
- Complex multi-currency FX revaluation and sub-ledger dimensions are deferred to future minor/superseding ADRs while preserving the integer-cent balanced-entry core.

## Verification

- Enforced at the database level via PostgreSQL `CHECK` constraints and foreign keys in `packages/kernel/src/schema.ts`.
- Verified continuously by `packages/kernel/src/kernel.invariants.test.ts` and `@tenon/sim-harness`.

## Revision History

- `1.0.0` (2026-12-17): Initial accepted specification for Phase 1.
