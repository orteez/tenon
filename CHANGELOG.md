# Changelog

All notable changes to **tenon** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.4.0] - 2026-12-18

### Added

- **Immutable Reversing Journal Entries & Permanent Fiscal Period Close (`@tenon/kernel`, ADR-0009):**
  - Added nullable `reversed_entry_id TEXT UNIQUE REFERENCES journal_entries(id)` to `journal_entries` and expanded `audit_logs.action` to include `'period_close'` and `'reversal'`.
  - Added `reverseJournalEntry()` and `POST /api/ledger/entries/:entryId/reverse` for RBAC-gated, reason-enforced 1:1 mirrored reversing entries with atomic audit logs and `tenon.ledger.reversed` outbox events.
  - Added `closeFiscalPeriod()` and `POST /api/periods/:periodId/close` to roll temporary revenue and expense balances into `3100 Retained Earnings`, permanently seal the fiscal period (`status: "closed"`), and block reopening closed periods in `setFiscalPeriodStatus()`.
  - Added `createInMemoryPgBoss()` and `POST /api/outbox/dispatch` for direct outbox dispatch from operators and development shells.
  - Extended `assertKernelInvariants()` (`@tenon/sim-harness`) with the **Reversal Mirror Invariant** verifying 1:1 debit/credit line mirroring and zero duplicate reversals.
- **Production PostgreSQL 16 & `pg-boss` Outbox Polling Runtime (`@tenon/api`, ADR-0010):**
  - Added `docker-compose.yml` (PostgreSQL 16 Alpine with persistent volume `tenon_pgdata` and `pg_isready` healthcheck) and `.env.example`.
  - Added `apps/api/src/postgres.ts` with Zod-validated `DatabaseConfigSchema` / `parseDatabaseConfig()`, `createPgBossAdapter()`, non-overlapping `startOutboxPoller()`, and idempotent `bootstrapPostgresDatabase()`, verified by `apps/api/src/postgres.test.ts`.
- **Two New Isolated Vertical Modules — 7-Module ERP (`packages/modules/`, ADR-0010):**
  - `@tenon/module-capital-contributions`: Equity share tranche issuance (`FOUNDER_COMMON`, `SEED_PREFERRED`, `SERIES_A_PREFERRED`) posting `DR 1000 Cash - Operating / CR 3000 Common Stock & Paid-In Capital`.
  - `@tenon/module-fixed-assets`: Capital equipment lifecycle with capitalization (`DR 1500 Property, Plant & Equipment / CR 1000 Cash - Operating`) and contra-asset depreciation (`DR 6300 Depreciation Expense / CR 1510 Accumulated Depreciation`).
- **Web Shell Controls & Polish (`apps/web`):**
  - Added interactive `"Dispatch Pending (N)"` outbox dispatch control and status notices to `OutboxMonitorView`, plus responsive table sizing and `FactoryStudio` state-node truncation polish.
- **Open-Source Governance & Community Standards (ADR-0010):**
  - Added `SECURITY.md`, `CHANGELOG.md`, `.github/ISSUE_TEMPLATE/bug_report.md`, `.github/ISSUE_TEMPLATE/new_module_proposal.md`, and `.github/pull_request_template.md`.
  - Added versioned ADRs `0009` and `0010`.

## [0.3.0] - 2026-12-18

### Added

- **Transactional Outbox (`pg-boss`) & Live Financial Statements (`@tenon/kernel`, `@tenon/sim-harness`, ADR-0007):**
  - Added atomic `outbox_events` emission inside `executeTransition()`, `PgBossLike` interface, `dispatchPendingOutboxEvents()`, `listOutboxEvents()`, and `GET /api/outbox`.
  - Added live `getFinancialStatements()` (Income Statement / P&L and Balance Sheet with `equationHolds` check) and `GET /api/ledger/statements`.
  - Expanded `assertKernelInvariants()` to enforce 1:1 transition-to-outbox atomicity and the fundamental accounting equation (`Assets === Liabilities + Equity + Net Income`) on every fuzz step.
- **Module Factory CLI (`@tenon/cli`, ADR-0008):**
  - Added `tenon` CLI (`scaffold`, `validate`, `fuzz`, `help`) generating isolated 5-file vertical slices pre-validated against `ModuleManifestSchema` and `runModuleFuzzSuite()`.
- **Standalone API Server Runtime (`@tenon/api`, ADR-0008):**
  - Added `createTenonApiRuntime()`, `createDefaultModuleRegistry()`, CORS middleware, `GET /api/runtime`, and Bun/Node HTTP server entrypoints (`apps/api/src/server.ts`).
- **Two New Vertical Modules — 5-Module ERP:**
  - `@tenon/module-expense-reports`: Employee T&E reimbursement workflow (`6100` Operating Expense / `2200` Accrued Reimbursements / `1000` Cash).
  - `@tenon/module-payroll-runs`: Department payroll run workflow (`6200` Salaries & Wages Expense / `2300` Payroll Liabilities / `1000` Cash).
- **Web Financial & Outbox Views (`apps/web`):**
  - Added `FinancialStatementsView` (live P&L, Balance Sheet, and accounting equation proof banner) and `OutboxMonitorView`.
  - Added versioned ADRs `0007` and `0008`.

## [0.2.0] - 2026-12-17

### Added

- **Multi-Module Vertical Factory & Shared Chart of Accounts (ADR-0005):**
  - Added `@tenon/module-sales-invoices` (Order-to-Cash: `1200` AR / `4000` Revenue / `1000` Cash) and `@tenon/module-inventory-adjustments` (Cycle-Count & Shrinkage Write-Offs: `5200` Variance Expense / `1300` Inventory).
  - Verified consolidated multi-module Trial Balance reconciliation across all vertical slices with zero cross-module imports or custom SQL tables.
- **Multi-Surface Shells & Interactive Factory Studio (ADR-0006):**
  - Added `apps/desktop` (Tauri v2 wrapper + capability-gated Hardware Bridge for scale, barcode, and printer peripherals).
  - Added `apps/mobile` (Expo + `expo-sqlite` Offline Intent Queue for offline-first field capture and idempotent sync).
  - Added interactive `FactoryStudio` inside `apps/web` for live manifest inspection, state-machine exploration, and hot-reloading manifests against the kernel.
  - Added versioned ADRs `0005` and `0006`.

## [0.1.0] - 2026-12-17

### Added

- **Immutable ERP Kernel (`@tenon/kernel`, ADR-0001):**
  - Double-entry General Ledger (`accounts`, `journal_entries`, `journal_lines`) with safe integer cents (`amount_cents BIGINT CHECK (amount_cents > 0)`), `fiscal_periods` locks, strict server-side RBAC, atomic `executeTransition()`, append-only `audit_logs`, and generic Hono HTTP router (`createKernelApp`).
- **Declarative Manifest Contract (`@tenon/manifest-sdk`, ADR-0002):**
  - TypeScript types, Zod validators (`ModuleManifestSchema`), `defineModule()`, and derived field/line computation helpers.
- **Deterministic Verification Harness (`@tenon/sim-harness`, ADR-0003):**
  - Zero-config `PGlite` simulation environment, `assertKernelInvariants()` oracle, and seeded `fast-check` stateful fuzzing (`runModuleFuzzSuite`).
- **First Vertical Module & Web Renderer Shell (ADR-0004):**
  - `@tenon/module-purchase-orders` (Procure-to-Pay: `1300` Inventory / `2110` GRNI / `2100` AP / `1000` Cash).
  - `apps/web` manifest-driven renderer built exclusively from 8 audited UI primitives.
- **Repository Foundations:**
  - GitHub Actions CI workflow (`.github/workflows/ci.yml`), `CONTRIBUTING.md`, MIT `LICENSE`, and versioned ADRs `0001`–`0004`.

[Unreleased]: https://github.com/orteez/tenon/compare/v0.4.0...HEAD
[0.4.0]: https://github.com/orteez/tenon/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/orteez/tenon/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/orteez/tenon/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/orteez/tenon/releases/tag/v0.1.0
