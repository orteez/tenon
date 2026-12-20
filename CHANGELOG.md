# Changelog

All notable changes to **tenon** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.7.0] - 2026-12-19

### Added

- **Period-Scoped & Comparative Statements (`@tenon/kernel`, ADR-0015):** `StatementPeriodOptions` / `StatementPeriod`, `getComparativeFinancialStatements()`, `?periodId=` / `?from=&to=` on `/api/ledger/statements`, `/api/ledger/cash-flow`, `/api/ledger/trial-balance`, new `GET /api/ledger/statements/compare?periodIds=`, and `CashFlowStatement.beginningCashCents`.
- **Straight-Line Schedules (`@tenon/manifest-sdk`, `@tenon/kernel`, ADR-0016):** `straight_line` ledger amounts, transition `schedule: { cadence: "monthly", completesTo? }`, `ScheduleCompleteError` (`SCHEDULE_COMPLETE`), `runScheduledTransitions()` and `POST /api/schedules/run` (dry run, idempotent per period, RBAC/lock-aware skips, never posts before a record's first ledger activity).
- **Harness invariant #11:** completed schedules posted exactly their total.
- **Web:** `PeriodSelector` with comparison and Δ columns on Financial Statements, period-scoped Trial Balance, cash roll-forward strip, and a "Run schedules" panel with dry-run preview and inline confirmation. Dev shell now runs on non-overlapping monthly fiscal periods.
- **Architecture Decision Records:** ADRs `0015` and `0016`.

### Changed

- **Breaking (modules):** `prepaid-expenses` `amortize` → scheduled `amortize_period`; `deferred-revenue` `recognize_revenue` → scheduled `recognize_period`; `fixed-assets` `record_depreciation` → scheduled `depreciate_period` over `usefulLifeMonths` (field `periodDepreciationCents` removed). Seeds keep identical final balances.
- Header period lock/close controls act on the period containing today.

### Fixed

- `closeFiscalPeriod()` closes only activity posted on or before the period end; later-dated P&L is no longer swept into Retained Earnings.

## [0.6.1] - 2026-12-19

### Added

- `TrialBalanceLine.normalBalance` and `TrialBalanceLine.isContra` (`@tenon/kernel`, OpenAPI), plus `naturalNormalBalance(type)`. Contra accounts such as `1510 Accumulated Depreciation` are flagged when their normal balance is opposite to their type's natural side.

### Changed

- Web Trial Balance shows contra accounts with a `CONTRA` tag and a parenthesized balance (`($300.00)`) so they read as reductions of their group.
- CI uses `actions/checkout@v5` (Node 20 deprecation).

## [0.6.0] - 2026-12-19

### Added

- **Trial Balance & Account Ledger Drill-Down (`@tenon/kernel`, ADR-0013):**
  - Added `TrialBalanceLine`, `AccountLedgerEntry`, `AccountLedger`, `getTrialBalance(db)`, and `getAccountLedger(db, accountCode)` in `packages/kernel/src/reports.ts`; `getFinancialStatements()` now embeds `trialBalance`.
  - Added `GET /api/ledger/accounts/:accountCode/entries` (404 `ACCOUNT_NOT_FOUND` for unknown codes) with running normal-balance-signed balances and reversal markers.
  - Added OpenAPI schemas `TrialBalanceLine`, `AccountLedger`, `AccountLedgerEntry` and the `AccountCodePath` parameter.
- **Trial Balance Invariant (`@tenon/sim-harness`, ADR-0013):** `assertKernelInvariants()` invariant #10 asserts a balanced trial balance consistent with raw journal lines, the Balance Sheet, and the Income Statement.
- **Chart-of-Accounts Governance (`@tenon/cli`, ADR-0013):** `buildConsolidatedChartOfAccounts()`, `findChartOfAccountsConflicts()` (name / type / normalBalance / code-range), `DEFAULT_MODULE_MANIFESTS`, and the `tenon coa [paths…] [--json]` command.
- **Web Trial Balance View (`apps/web`, ADR-0013):** `TrialBalanceView` with balanced badge, grouped account table, and accessible account-ledger drill-down panel.
- **Two New Isolated Vertical Modules — 11-Module ERP (`packages/modules/`, ADR-0014):**
  - `@tenon/module-notes-payable`: `fund_loan` (`DR 1000 / CR 2400`), repeatable `pay_interest` (`DR 6500 / CR 1000`), `repay_loan` (`DR 2400 / CR 1000`), `cancel`; 3 seeds; fuzz seed `20261226`.
  - `@tenon/module-prepaid-expenses`: `pay_upfront` (`DR 1400 / CR 1000`), `amortize` (`DR 6400 / CR 1400`), `cancel`; 3 seeds; fuzz seed `20261227`.
- **Architecture Decision Records:** Added versioned ADRs `0013` and `0014`.

### Changed

- Cash-flow classifier now treats `24xx` (long-term debt) counter-accounts as **financing** (precedence: equity → `24xx` → `15xx` investing → operating).
- Web shell is now responsive: below `lg` the navigation rail becomes an off-canvas drawer (menu button, backdrop, Escape to close), header controls wrap, and wide tables scroll within their cards — no horizontal page scroll at phone widths.
- `GET /api/ledger/trial-balance` now returns `{ lines, totalDebitCents, totalCreditCents, isBalanced, generatedAt, accounts }`; `getTrialBalance` moved from `ledger.ts` to `reports.ts` (still exported from `@tenon/kernel`).

### Deprecated

- `TrialBalance.accounts` (legacy per-account rows including zero-activity accounts). Use `TrialBalance.lines`.

## [0.5.0] - 2026-12-18

### Added

- **Direct-Method Statement of Cash Flows & Reconciliation Invariant (`@tenon/kernel`, `@tenon/sim-harness`, ADR-0011):**
  - Added `CashFlowCategory`, `CashFlowLineItem`, `CashFlowStatement`, and `getCashFlowStatement(db, cashAccountCode = "1000")` in `packages/kernel/src/reports.ts` (re-exported via `packages/kernel/src/index.ts`).
  - Classifies net cash deltas per journal entry by counter-account precedence (`equity` → `financing`, `15xx` fixed assets → `investing`, else `operating`), excludes zero-net cash-to-cash entries, and nets reversing entries cleanly in the same activity category.
  - Added `GET /api/ledger/cash-flow` (accepting optional `?account=` query parameter defaulting to `"1000"`).
  - Extended `assertKernelInvariants()` (`@tenon/sim-harness`) to assert `reconcilesWithBalanceSheet === true` (`endingCashCents === balanceSheetCashCents`) on every invariant check and fuzz run.
- **Dynamic OpenAPI `3.1.0` Spec & CLI Catalog Export (`@tenon/api`, `@tenon/cli`, ADR-0012):**
  - Added zero-dependency `generateOpenApiSpec()` (`apps/api/src/openapi.ts`) and `GET /api/openapi.json` emitting core kernel routes, dynamic per-module CRUD/transition routes, and manifest-derived component schemas, verified by `apps/api/src/openapi.test.ts`.
  - Added `buildModuleCatalogSummary()` (`packages/cli/src/export-schema.ts`) exporting structured catalog metadata per registered `ModuleManifest`.
- **Two New Isolated Vertical Modules — 9-Module ERP (`packages/modules/`, ADR-0012):**
  - `@tenon/module-deferred-revenue`: Contract liability & revenue recognition (`collect_upfront`: `DR 1000 Cash / CR 2300 Deferred Revenue`; `recognize_revenue`: `DR 2300 Deferred Revenue / CR 4000 Revenue`; `cancel`: `draft -> cancelled`), with 3 B2B SaaS contract seeds and deterministic fuzz test (`seed: 20261224`).
  - `@tenon/module-vendor-credits`: Supplier credit memo workflow (`submit`, `return_draft`, `apply_credit`: `DR 2100 Accounts Payable / CR 1300 Inventory`; `void_credit`: `draft -> voided`), with 2 seed records and deterministic fuzz test (`seed: 20261225`).
- **Web UI Three-Statement Card & Period Close Confirmation (`apps/web`, ADR-0011):**
  - Exported `CashFlowCategory`, `CashFlowLineItemDto`, and `CashFlowStatementDto` from `apps/web/src/reports/FinancialStatementsView.tsx` and added the **Statement of Cash Flows (Direct Method)** card with reconciliation badge, categorized activity sections, empty states, and ending cash summary footer.
  - Added explicit confirmation UI for permanent fiscal period close (`POST /api/periods/:periodId/close`).
- **Architecture Decision Records:**
  - Added versioned ADRs `0011` and `0012`.

### Changed

- Embedded `cashFlowStatement` in `getFinancialStatements()` and updated the `FinancialStatements` return type (`packages/kernel/src/reports.ts`) and `GET /api/ledger/statements` response payload (kept optional on the Web UI DTO for backwards compatibility).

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

[Unreleased]: https://github.com/orteez/tenon/compare/v0.5.0...HEAD
[0.5.0]: https://github.com/orteez/tenon/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/orteez/tenon/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/orteez/tenon/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/orteez/tenon/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/orteez/tenon/releases/tag/v0.1.0
