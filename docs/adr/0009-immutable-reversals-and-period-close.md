# ADR-0009: Immutable Reversing Journal Entries & Permanent Fiscal Period Close

- **Version:** 1.0.0
- **Status:** Accepted
- **Date:** 2026-12-18
- **Scope:** `@tenon/kernel`, `@tenon/sim-harness`
- **Supersedes:** None

## Context

ADR-0001 established `@tenon/kernel`'s double-entry General Ledger and fiscal period locks, and ADR-0007 added the transactional outbox (`outbox_events`) and live GAAP-aligned Income Statement and Balance Sheet reports (`getFinancialStatements`). ADR-0007 explicitly deferred two foundational accounting controls required for audit-grade ERP operation:

1. **Error Correction Without Mutation:** In GAAP/IFRS accounting, posted General Ledger entries MUST NEVER be edited (`UPDATE`) or deleted (`DELETE`). Silently mutating historical journal lines destroys the audit trail, breaks reconciliations, and invalidates previously issued financial statements. Corrections must instead be recorded as immutable, 1:1 mirrored reversing journal entries.
2. **Permanent Period-End Close:** Locking a fiscal period (`status: "locked"`) temporarily prevents new postings, whereas closing a fiscal period (`status: "closed"`) is a permanent accounting event that rolls temporary Income Statement (revenue and expense) balances into `3100 Retained Earnings` and seals the period against both future postings and reopening.

Per ADR-0001 governance, these controls belong exclusively in the immutable `@tenon/kernel`, must remain 100% backwards-compatible with existing exports and vertical modules, and must be continuously verified by `@tenon/sim-harness`.

## Decision

Extend `@tenon/kernel` and `@tenon/sim-harness` additively with immutable reversing entries, permanent period-end closing entries, built-in outbox dispatch controls, and reversal mirror invariants:

1. **Schema Extensions (`packages/kernel/src/schema.ts`):**
   - Adds a nullable self-referencing column `reversed_entry_id TEXT UNIQUE REFERENCES journal_entries(id)` (`reversedEntryId` in Drizzle `journalEntries`) to `journal_entries`. The database-level `UNIQUE` constraint guarantees at most one reversing entry can ever reference a given original journal entry.
   - Expands the `audit_logs.action` database constraint to `CHECK (action IN ('create', 'update', 'transition', 'period_lock', 'period_close', 'reversal'))` so ledger reversals and period-end closes are recorded as first-class append-only audit events.
2. **Immutable Reversing Journal Entries (`reverseJournalEntry` in `packages/kernel/src/ledger.ts`):**
   - Posted `journal_entries` and `journal_lines` remain strictly append-only; no update or delete endpoints or helper functions exist for posted ledger rows.
   - `reverseJournalEntry(db, { entryId, actor, reason, postingDate? })`:
     - Enforces strict RBAC via `assertActorHasRole(actor, ["finance_manager", "controller", "accountant"], { action: "kernel:ledger:reverse", moduleId: "kernel:ledger" })`.
     - Requires a non-empty `reason` string (throwing `ValidationError` if blank).
     - Executes atomically inside `db.transaction`:
       - Loads the original `journal_entries` row (throwing `RecordNotFoundError` if absent) and verifies no existing entry already has `reversed_entry_id === entryId` (throwing `InvalidStateTransitionError` on duplicate reversal attempts).
       - Loads the original `journal_lines` and constructs an exact 1:1 mirror by flipping `"debit"` ↔ `"credit"` while preserving identical `accountCode` and `amountCents`, prefixing each memo with `"Reversal: ..."`.
       - Posts the reversing entry via `postJournalEntry` (automatically enforcing open fiscal period locks for `postingDate`, active Chart of Accounts validation, and `SUM(debits) === SUM(credits)`) with `reversedEntryId: original.id`.
       - Appends an `audit_logs` row (`moduleId: "kernel:ledger"`, `recordId: original.id`, `action: "reversal"`, `journalEntryId: reversing.entry.id`, `reason`) and an `outbox_events` row (`topic: "tenon.ledger.reversed"`, `idempotencyKey: "rev_" + original.id`) in the same transaction.
   - Exposed via `POST /api/ledger/entries/:entryId/reverse`.
3. **Permanent Fiscal Period Close (`closeFiscalPeriod` & Sealed Period Immutability in `packages/kernel/src/ledger.ts`):**
   - `setFiscalPeriodStatus` enforces permanent immutability for closed periods: if `current.status === "closed"` and the requested `status !== "closed"`, the kernel throws `PeriodLockedError` ("Closed fiscal period cannot be reopened").
   - `closeFiscalPeriod(db, { periodId, actor, reason? })`:
     - Enforces RBAC via `assertActorHasRole(actor, ["finance_manager", "controller"], { action: "kernel:fiscal_periods:close", moduleId: "kernel:fiscal_periods" })`.
     - Executes atomically inside `db.transaction`:
       - Loads the target period (throwing `RecordNotFoundError` if missing) and rejects already-closed periods with `PeriodLockedError`.
       - Computes live revenue and expense balances via `getTrialBalance(tx)` prior to sealing so the closing journal entry posts inside the open period window.
       - If any revenue or expense account has a non-zero net balance, idempotently ensures equity account `3100 Retained Earnings` (`type: "equity"`, `normalBalance: "credit"`) exists in `accounts`, builds balanced closing lines that zero out every non-zero revenue account (debiting credit balances, crediting debit balances) and expense account (crediting debit balances, debiting credit balances), and posts the net difference to `3100 Retained Earnings` (credit for Net Income > 0, debit for Net Loss < 0; omitted when offsetting P&L balances net to zero). Posts the closing entry via `postJournalEntry` (`moduleId: "kernel:fiscal_periods"`, `recordId: periodId`, `transitionId: "period_close"`).
       - Seals the period (`status: "closed"`, `lockedBy: actor.id`, `lockedAt: now`), appends `audit_logs` (`action: "period_close"`), and inserts `outbox_events` (`topic: "tenon.period.closed"`).
   - Exposed via `POST /api/periods/:periodId/close`.
   - `packages/kernel/src/outbox.ts` also exports `createInMemoryPgBoss()` and `packages/kernel/src/http.ts` adds `POST /api/outbox/dispatch` (accepting an optional `boss?: PgBossLike` on `KernelAppOptions`) so operators and local shells can trigger transactional outbox dispatch cleanly for transition, reversal, and period-close events.
4. **Reversal Mirror Invariant (`assertKernelInvariants` in `packages/sim-harness/src/invariants.ts`):**
   - Kernel-owned journal entries (`entry.moduleId.startsWith("kernel:")`, such as reversals and period-close entries) are exempted from the vertical-module `module_records` existence check while continuing to be verified by all per-entry and global `SUM(debits) === SUM(credits)` and accounting-equation invariants.
   - Adds the **Reversal Mirror Invariant**: for every `journal_entries` row where `reversedEntryId !== null`, `assertKernelInvariants()` verifies that the referenced original entry exists, no two entries reverse the same original entry, and the reversing entry's lines are an exact 1:1 debit/credit mirror of the original entry's lines (`accountCode`, `amountCents`, and opposite `side`).

## Consequences

- Historical General Ledger entries remain strictly immutable and auditable; erroneous postings can be neutralized cleanly with full actor attribution, mandatory rationale, and outbox notification.
- Closing a fiscal period permanently transfers temporary P&L balances into permanent `3100 Retained Earnings` equity while keeping `getFinancialStatements()`'s Balance Sheet equation (`Assets === Liabilities + Equity + Net Income`) continuously satisfied before and after close.
- Database-level `UNIQUE` constraints on `reversed_entry_id` and continuous verification in `assertKernelInvariants()` prevent double-reversals or partial/asymmetric reversal entries from ever entering the ledger.
- Multi-period comparative income statements (filtering trial balances strictly by `period_id` rather than cumulative post-close balances) remain a clean additive enhancement for a future ADR.

## Verification

- Database constraints (`reversed_entry_id UNIQUE REFERENCES journal_entries(id)` and expanded `audit_logs.action` `CHECK`) verified in `packages/kernel/src/schema.ts`.
- Kernel invariant and HTTP integration suite in `packages/kernel/src/kernel.invariants.test.ts` covering:
  - `reverseJournalEntry`: exact 1:1 mirror lines, double-reversal rejection, RBAC denial, blank-reason rejection, locked-period rejection, and `POST /api/ledger/entries/:entryId/reverse`.
  - `closeFiscalPeriod`: transfer of Net Income/Loss to `3100 Retained Earnings`, P&L zeroing, permanent seal preventing reopening, and `POST /api/periods/:periodId/close`.
  - `POST /api/outbox/dispatch` and `createInMemoryPgBoss()`.
- Continuous verification via `assertKernelInvariants()` (including the Reversal Mirror Invariant) across all vertical module fuzz suites under `bun run test:invariants`, `bun run lint`, and `bun run typecheck`.

## Revision History

- `1.0.0` (2026-12-18): Initial accepted specification for Phase 4 immutable reversing journal entries, permanent fiscal period close into `3100 Retained Earnings`, outbox dispatch endpoint, and reversal mirror invariants.
