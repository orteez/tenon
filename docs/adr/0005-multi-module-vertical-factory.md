# ADR-0005: Multi-Module Vertical Factory & Shared Chart of Accounts

- **Version:** 1.0.0
- **Status:** Accepted
- **Date:** 2026-12-17
- **Scope:** `packages/modules/*`, `@tenon/kernel`, `@tenon/sim-harness`
- **Supersedes:** None

## Context

An ERP module factory must scale horizontally across distinct business domains—such as Procure-to-Pay (`purchase-orders`), Order-to-Cash (`sales-invoices`), and Warehouse Operations (`inventory-adjustments`)—without accumulating bespoke backend tables, cross-module ORM imports, or fragmented financial sub-ledgers. When vertical modules share tables directly or maintain separate accounting pipelines, changes in one domain break others and destroy consolidated trial balance integrity.

## Decision

Multiple vertical modules coexist on a single immutable `@tenon/kernel` database and unified General Ledger under four strict isolation rules:

1. **Isolated 3–5 File Vertical Slices (`packages/modules/<module-id>/`):**
   - Each module is packaged independently (`@tenon/module-purchase-orders`, `@tenon/module-sales-invoices`, `@tenon/module-inventory-adjustments`) and contains only a declarative slice: `package.json`, `src/manifest.ts` (exported via `defineModule()`), `src/seed.ts`, `src/index.ts`, and `src/<module-id>.invariants.test.ts`.
   - Modules write zero SQL migrations, zero HTTP handlers, and zero UI components. Registering a module in `createKernelApp({ db, manifests })` immediately exposes CRUD, state transitions, audit logs, and ledger reporting for that module.
2. **Single Kernel Schema & Zero Cross-Module Table Coupling:**
   - All vertical records live in the kernel's generic `module_records` table partitioned by `module_id`, with append-only `audit_logs` and double-entry `journal_entries` / `journal_lines` referencing the same `(module_id, record_id)` pair.
   - Modules MUST NOT import other vertical module packages, define custom SQL tables, or issue cross-module foreign keys or queries. Cross-domain economic effects reconcile exclusively through the shared double-entry General Ledger and shared `fiscal_periods`.
3. **Shared Chart of Accounts (`seedChartOfAccounts`):**
   - Each module declares the subset of accounts its `ledgerHooks` reference. At startup, `seedChartOfAccounts` merges all registered module accounts idempotently (`ON CONFLICT (code) DO NOTHING`) into the single `accounts` table, producing one consolidated Trial Balance across all verticals:

   | Code | Account Name | Type | Normal Balance | Modules |
   | --- | --- | --- | --- | --- |
   | `1000` | Cash - Operating | `asset` | `debit` | `purchase-orders`, `sales-invoices` |
   | `1200` | Accounts Receivable | `asset` | `debit` | `sales-invoices` |
   | `1300` | Inventory - Raw & Finished Goods | `asset` | `debit` | `purchase-orders`, `inventory-adjustments` |
   | `2100` | Accounts Payable | `liability` | `credit` | `purchase-orders` |
   | `2110` | Goods Received Not Invoiced (GRNI) | `liability` | `credit` | `purchase-orders` |
   | `4000` | Product & Service Revenue | `revenue` | `credit` | `sales-invoices` |
   | `5200` | Inventory Shrinkage & Variance Expense | `expense` | `debit` | `inventory-adjustments` |

   - Example cross-module reconciliation: `purchase-orders` debits `1300` Inventory on goods receipt (`DR 1300 / CR 2110`), clears `2110` to `2100` AP on billing, and credits `1000` Cash on payment; `sales-invoices` debits `1200` AR / credits `4000` Revenue on issue and debits `1000` Cash / credits `1200` AR on collection; `inventory-adjustments` debits `5200` Inventory Shrinkage & Variance Expense / credits `1300` Inventory on write-off. Every posting balances independently and aggregates into a single balanced Trial Balance.
4. **Per-Module Deterministic Fuzz Verification (`runModuleFuzzSuite`):**
   - Every vertical module MUST ship its own Vitest invariant suite exercising happy-path lifecycles, trial balance expectations, RBAC rejections, fiscal period lock enforcement, and a seeded `fast-check` fuzz run via `runModuleFuzzSuite(manifest, { numRuns, maxCommandsPerRun, seed })` with `assertKernelInvariants()` checked after every step.

## Consequences

- Contributors and AI agents can add new ERP domains in 5 isolated files with zero risk of breaking existing vertical modules or corrupting the General Ledger.
- Consolidated financial statements (Cash, Inventory, AR, AP, Revenue, Variance Expense) stay automatically synchronized across modules without ETL jobs or inter-module coupling.
- Account code collisions with conflicting types or normal balances are a governance concern: new shared account codes must conform to the canonical Chart of Accounts conventions (1xxx Assets, 2xxx Liabilities, 3xxx Equity, 4xxx Revenue, 5xxx Expenses).
- Workflows requiring synchronous cross-module orchestration (e.g., automatic COGS recognition linking a Sales Invoice shipment to Inventory costing) will be introduced in a future ADR via kernel-level event/saga primitives rather than direct module-to-module imports.

## Verification

- Per-module lifecycle and `fast-check` fuzz suites:
  - `packages/modules/purchase-orders/src/purchase-orders.invariants.test.ts`
  - `packages/modules/sales-invoices/src/sales-invoices.invariants.test.ts`
  - `packages/modules/inventory-adjustments/src/inventory-adjustments.invariants.test.ts`
- Executed together under `bun run test:invariants` alongside `bun run lint` and `bun run typecheck`.

## Revision History

- `1.0.0` (2026-12-17): Initial accepted specification for Phase 2 multi-module vertical factory.
