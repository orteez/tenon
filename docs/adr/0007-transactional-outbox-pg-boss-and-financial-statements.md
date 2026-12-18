# ADR-0007: Transactional Outbox, `pg-boss` Dispatch & Live Financial Statements

- **Version:** 1.0.0
- **Status:** Accepted
- **Date:** 2026-12-18
- **Scope:** `@tenon/kernel`, `@tenon/sim-harness`, `apps/web`
- **Supersedes:** None

## Context

ADR-0001 established the immutable `@tenon/kernel` around atomic PostgreSQL state transitions and a balanced double-entry General Ledger, and ADR-0005 mandated that vertical modules remain strictly isolated with zero cross-module table coupling or imports. As `tenon` scales to downstream integrations (webhooks, ERP notifications, asynchronous cross-module orchestration) and expands its shared Chart of Accounts across Procure-to-Pay (`purchase-orders`), Order-to-Cash (`sales-invoices`), Warehouse Operations (`inventory-adjustments`), Employee Reimbursements (`expense-reports`), and Payroll (`payroll-runs`), two gaps emerge:

1. **Dual-Write Event Hazard:** Publishing workflow events to an external queue or webhook after `COMMIT` risks silently losing events on process crash or leaking ghost events on transaction rollback.
2. **Consolidated Financial Reporting:** A raw Trial Balance verifies `SUM(debits) === SUM(credits)` but does not directly expose GAAP-aligned Income Statement (P&L) and Balance Sheet views or continuously assert the fundamental accounting equation (`Assets === Liabilities + Equity + Net Income`) across every workflow step.

Per ADR-0001 governance, any extension to `@tenon/kernel` must be strictly additive, documented in a versioned ADR, and gated by `@tenon/sim-harness`.

## Decision

Extend `@tenon/kernel` and `@tenon/sim-harness` additively—preserving 100% backwards compatibility with all existing kernel exports and HTTP endpoints—with four cohesive primitives:

1. **Atomic Transactional Outbox (`outbox_events` in `packages/kernel/src/schema.ts` & `engine.ts`):**
   - Adds the `outbox_events` table to `KERNEL_SCHEMA_SQL` and Drizzle `kernelSchema` (`outboxEvents`, `OutboxEventRow`), enforcing database-level invariants:
     - Primary key `id` (`out_<uuid>`), `topic` (e.g., `"tenon.transition.executed"`), `module_id`, `record_id`, `transition_id`, and foreign key `audit_log_id REFERENCES audit_logs(id)`.
     - JSONB `payload` containing `{ moduleId, recordId, transitionId, fromState, toState, actorId, journalEntryIds }`.
     - Unique `idempotency_key` (`${idempotencyKey}:outbox` when caller-supplied, otherwise `out_${auditLog.id}`).
     - Delivery lifecycle columns: `status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dispatched', 'failed'))`, `attempts INTEGER NOT NULL DEFAULT 0`, `dispatched_at TIMESTAMPTZ`, `last_error TEXT`, and `created_at TIMESTAMPTZ`.
   - Inside `executeTransition()`'s existing PostgreSQL transaction—immediately after inserting the transition's `audit_logs` row—the kernel atomically inserts one `outbox_events` row and returns it on `TransitionResult.outboxEvent`. Any RBAC, guard, period-lock, or ledger failure rolls back record state, journal entries, audit log, and outbox event together.
2. **`pg-boss`-Compatible Outbox Dispatcher (`packages/kernel/src/outbox.ts`):**
   - Defines a minimal `PgBossLike` interface (`send(queue, data, options?: { singletonKey?: string; retryLimit?: number }): Promise<string | null>`), decoupling the kernel from concrete transport drivers so production deployments attach directly to PostgreSQL-backed `pg-boss` (zero Redis/Kafka/RabbitMQ infrastructure) while CI uses deterministic in-memory doubles.
   - `dispatchPendingOutboxEvents(db, boss, options?)` polls `pending` rows in FIFO order (`created_at ASC`, default `batchSize = 50`) and publishes each via `boss.send(event.topic, event.payload, { singletonKey: event.idempotencyKey, retryLimit: 5 })`:
     - On success, marks the row `dispatched`, increments `attempts`, clears `last_error`, and records `dispatched_at`.
     - On error, increments `attempts` and records `last_error`, keeping status `pending` for retry until `attempts >= 5`, at which point the row transitions to `failed` to prevent infinite poison-pill loops.
   - Exposes `listOutboxEvents(db, filter?)` and read-only HTTP observability via `GET /api/outbox` (surfaced in `apps/web/src/reports/OutboxMonitorView.tsx`).
3. **Live Financial Statements (`getFinancialStatements` in `packages/kernel/src/reports.ts`):**
   - Derives live `IncomeStatement` and `BalanceSheet` reports directly from `getTrialBalance(db)` in safe integer cents—eliminating denormalized balance tables and batch ETL drift:
     - **Income Statement (P&L):** partitions `revenue` (credit-normal) and `expense` (debit-normal) accounts into `revenueAccounts`, `expenseAccounts`, `totalRevenueCents`, `totalExpenseCents`, and `netIncomeCents` (`totalRevenueCents - totalExpenseCents`).
     - **Balance Sheet:** partitions `asset` (debit-normal), `liability` (credit-normal), and `equity` (credit-normal) accounts into `assetAccounts`, `liabilityAccounts`, `equityAccounts`, `totalAssetsCents`, `totalLiabilitiesCents`, `totalEquityCents`, `retainedEarningsCents` (live `netIncomeCents`), `totalLiabilitiesAndEquityCents` (`totalLiabilitiesCents + totalEquityCents + retainedEarningsCents`), and `equationHolds` (`totalAssetsCents === totalLiabilitiesAndEquityCents`).
   - Exposed via `GET /api/ledger/statements` and rendered in `apps/web/src/reports/FinancialStatementsView.tsx` alongside a live accounting-equation proof banner.
4. **Expanded Global Invariant Oracle (`assertKernelInvariants` in `@tenon/sim-harness`):**
   - Adds `outbox_events` to `createSimEnvironment(...).reset()` (`packages/sim-harness/src/env.ts`) and adds `outboxEventCount` to `InvariantReport` (`packages/sim-harness/src/invariants.ts`).
   - Enforces two new invariants after **every single step** in every module fuzz run:
     - **1:1 Transition-to-Outbox Atomicity:** every `audit_logs` row with `action === "transition"` MUST map to exactly one `outbox_events` row (`auditLogId === log.id`), and zero orphaned `outbox_events` rows may exist.
     - **Accounting Equation Proof:** invokes `getFinancialStatements(db)` and throws `InvariantViolationError` if `!statements.balanceSheet.equationHolds` (`Assets !== Liabilities + Equity + Net Income`).

## Consequences

- Existing kernel callers (`createRecord`, `updateRecord`, `executeTransition`, `createKernelApp`) remain 100% backwards-compatible while gaining guaranteed atomic event emission and live GAAP-aligned reporting.
- Relying on `pg-boss` over PostgreSQL keeps the production operational footprint to a single database engine while guaranteeing `singletonKey`-deduplicated at-least-once job delivery.
- Any Chart of Accounts classification error, sign inversion, or missing/duplicate outbox emission is caught deterministically on the exact failing fuzz step by `assertKernelInvariants()`.
- Year-end closing entries (rolling temporary revenue/expense accounts into permanent Retained Earnings equity accounts) and operator dead-letter replay for `failed` outbox events are intentionally deferred to future minor or superseding ADRs.

## Verification

- Database constraints (`CHECK` on `outbox_events.status`, `UNIQUE` on `idempotency_key`, FK to `audit_logs(id)`) verified in `packages/kernel/src/schema.ts`.
- Kernel invariant & HTTP integration suite in `packages/kernel/src/kernel.invariants.test.ts` (atomic outbox emission on transition, `dispatchPendingOutboxEvents` success and retry-limit exhaustion against `PgBossLike`, `getFinancialStatements()` accounting equation proof, and `GET /api/ledger/statements` + `GET /api/outbox`).
- Continuous per-step fuzz enforcement in `packages/sim-harness/src/invariants.ts` across all vertical modules under `bun run test:invariants`, alongside `bun run lint` and `bun run typecheck`.

## Revision History

- `1.0.0` (2026-12-18): Initial accepted specification for Phase 3 transactional outbox, `pg-boss` dispatch, live financial statements, and expanded kernel invariants.
