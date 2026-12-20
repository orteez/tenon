# tenon

Open-source, AI-forward ERP & Software Module Factory.

> **Golden Rule:** Make the core invariants immutable, treat every feature and UI as disposable agent-generated config, and gate every change on deterministic verification.

## Monorepo Layout

```
├── docs/adr/                          # Versioned Architecture Decision Records (ADR-0001..0016)
├── docker-compose.yml                 # Local PostgreSQL 16 production-parity stack
├── packages/
│   ├── kernel/                        # IMMUTABLE (@tenon/kernel) — Double-entry GL, reversals, period close, RBAC, transitions, audit log, transactional outbox (pg-boss), Three-Statement Financials (P&L, BS, Cash Flow), Trial Balance & account ledger drill-down, period-scoped/comparative statements, straight-line schedule runner, Hono router
│   ├── manifest-sdk/                  # IMMUTABLE (@tenon/manifest-sdk) — ModuleManifest TypeScript types, Zod validators, derived computations
│   ├── sim-harness/                   # IMMUTABLE (@tenon/sim-harness) — PGlite simulation env, assertKernelInvariants(), fast-check fuzzer
│   ├── cli/                           # (@tenon/cli) — Module Factory CLI (scaffold, validate, fuzz, export-schema, coa)
│   └── modules/                       # AGENT-WRITABLE isolated 5-file vertical slices
│       ├── purchase-orders/           # Procure-to-Pay (Inventory / GRNI / AP / Cash)
│       ├── sales-invoices/            # Order-to-Cash (AR / Revenue / Cash)
│       ├── inventory-adjustments/     # Cycle-Count & Shrinkage Write-Offs (Variance Expense / Inventory)
│       ├── expense-reports/           # Employee T&E Reimbursements (Operating Expense / Accrued Reimbursements / Cash)
│       ├── payroll-runs/              # Department Payroll Runs (Salaries Expense / Payroll Liabilities / Cash)
│       ├── capital-contributions/     # Shareholder Equity Funding (Cash / Common Stock & Paid-In Capital)
│       ├── fixed-assets/              # Fixed Assets & Straight-Line Depreciation (PP&E / Contra-Asset Accum. Depr. / Depr. Expense)
│       ├── deferred-revenue/          # Deferred Revenue & Recognition (Cash / Deferred Revenue Liability / Revenue)
│       ├── vendor-credits/            # Vendor Credit Memos (AP / Inventory)
│       ├── notes-payable/             # Term Loans & Interest (Cash / Notes Payable / Interest Expense)
│       └── prepaid-expenses/          # Prepaid Assets & Amortization (Cash / Prepaid Expenses / Expense)
└── apps/
    ├── api/                           # IMMUTABLE (@tenon/api) — Standalone Hono runtime (PGlite or PostgreSQL 16 + pg-boss) + dynamic OpenAPI 3.1 (/api/openapi.json)
    ├── web/                           # IMMUTABLE (@tenon/web) — 8 audited UI primitives + Factory Studio + Three-Statement Financials + Trial Balance drill-down + Outbox Monitor
    ├── desktop/                       # IMMUTABLE (@tenon/desktop) — Tauri v2 wrapper + capability-gated Hardware Bridge
    └── mobile/                        # IMMUTABLE (@tenon/mobile) — Expo + expo-sqlite Offline Intent Queue
```

## Architecture Decision Records

All core invariants and architectural contracts are versioned in [`docs/adr/`](./docs/adr/README.md):

- [ADR-0001](./docs/adr/0001-immutable-kernel-and-double-entry-ledger.md) (`v1.0.0`): Immutable Kernel & Double-Entry General Ledger
- [ADR-0002](./docs/adr/0002-declarative-module-manifest-contract.md) (`v1.0.0`): Declarative `ModuleManifest` Contract (`@tenon/manifest-sdk`)
- [ADR-0003](./docs/adr/0003-deterministic-verification-harness.md) (`v1.0.0`): Deterministic Verification Harness (`@tenon/sim-harness`)
- [ADR-0004](./docs/adr/0004-manifest-driven-ui-primitives.md) (`v1.0.0`): Manifest-Driven Renderer Shells & 8 Audited UI Primitives
- [ADR-0005](./docs/adr/0005-multi-module-vertical-factory.md) (`v1.0.0`): Multi-Module Vertical Factory & Shared Chart of Accounts
- [ADR-0006](./docs/adr/0006-multi-surface-shells-and-factory-studio.md) (`v1.0.0`): Multi-Surface Shells & Interactive Factory Studio
- [ADR-0007](./docs/adr/0007-transactional-outbox-pg-boss-and-financial-statements.md) (`v1.0.0`): Transactional Outbox (`pg-boss`) & Live Financial Statements
- [ADR-0008](./docs/adr/0008-module-factory-cli-and-standalone-api.md) (`v1.0.0`): Module Factory CLI (`@tenon/cli`) & Standalone API Runtime (`@tenon/api`)
- [ADR-0009](./docs/adr/0009-immutable-reversals-and-period-close.md) (`v1.0.0`): Immutable Reversing Entries & Permanent Period-End Close
- [ADR-0010](./docs/adr/0010-production-postgres-pg-boss-and-release-governance.md) (`v1.0.0`): Production PostgreSQL / `pg-boss` Runtime & Open-Source Release Governance
- [ADR-0011](./docs/adr/0011-three-statement-cash-flow-and-reconciliation.md) (`v1.0.0`): Three-Statement Cash Flow & Reconciliation Invariant
- [ADR-0012](./docs/adr/0012-dynamic-openapi-and-nine-module-erp.md) (`v1.0.0`): Dynamic OpenAPI 3.1 Specification & Nine-Module ERP Suite
- [ADR-0013](./docs/adr/0013-trial-balance-account-ledger-and-coa-governance.md) (`v1.0.0`): Trial Balance, Account Ledger Drill-Down, Debt-Financing Classification & Chart-of-Accounts Governance
- [ADR-0014](./docs/adr/0014-debt-financing-prepaids-and-eleven-module-erp.md) (`v1.0.0`): Notes Payable, Prepaid Expenses & Eleven-Module ERP Suite
- [ADR-0015](./docs/adr/0015-period-scoped-and-comparative-statements.md) (`v1.0.0`): Period-Scoped & Comparative Financial Statements
- [ADR-0016](./docs/adr/0016-straight-line-schedules-and-scheduled-transitions.md) (`v1.0.0`): Straight-Line Schedules & the Scheduled-Transition Runner

## Quick Start

```bash
bun install
bun run dev:web          # Web shell + live PGlite kernel hosting all 11 modules
bun run dev:api          # Standalone Hono API server on port 3001 (OpenAPI 3.1 at /api/openapi.json)
bun run tenon --help     # Module Factory CLI (scaffold / validate / fuzz / coa)
bun run tenon coa        # Consolidated chart of accounts + cross-module conflict check
```

For production-parity PostgreSQL 16 locally:

```bash
docker compose up -d postgres
cp .env.example .env
```

## CI Gate

Every change is gated on deterministic verification (enforced locally and via [`.github/workflows/ci.yml`](./.github/workflows/ci.yml)):

```bash
bun run lint             # biome check .
bun run typecheck        # tsc --noEmit
bun run test:invariants  # vitest run --bail=1 --reporter=dot
bun run build:web        # vite production bundle
```

Or run the full local gate in one command:

```bash
bun run ci && bun run build:web
```

## Open-Source Governance & License

- [CONTRIBUTING.md](./CONTRIBUTING.md) — Immutable core boundaries, module authoring rules, and ADR policy
- [SECURITY.md](./SECURITY.md) — Vulnerability disclosure policy and kernel security guarantees
- [CHANGELOG.md](./CHANGELOG.md) — Semantic release history
- [LICENSE](./LICENSE) — MIT License