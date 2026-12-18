# tenon

Open-source, AI-forward ERP & Software Module Factory.

> **Golden Rule:** Make the core invariants immutable, treat every feature and UI as disposable agent-generated config, and gate every change on deterministic verification.

## Monorepo Layout

```
├── docs/adr/                          # Versioned Architecture Decision Records (ADRs)
├── packages/
│   ├── kernel/                        # IMMUTABLE (@tenon/kernel) — Double-entry GL, RBAC, period locks, transitions, audit log, transactional outbox (pg-boss), Financial Statements, Hono router
│   ├── manifest-sdk/                  # IMMUTABLE (@tenon/manifest-sdk) — ModuleManifest TypeScript types, Zod validators, derived computations
│   ├── sim-harness/                   # IMMUTABLE (@tenon/sim-harness) — PGlite simulation env, assertKernelInvariants(), fast-check fuzzer
│   ├── cli/                           # (@tenon/cli) — Module Factory CLI (scaffold, validate, fuzz)
│   └── modules/                       # AGENT-WRITABLE isolated 5-file vertical slices
│       ├── purchase-orders/           # Procure-to-Pay (Inventory / GRNI / AP / Cash)
│       ├── sales-invoices/            # Order-to-Cash (AR / Revenue / Cash)
│       ├── inventory-adjustments/     # Cycle-Count & Shrinkage Write-Offs (Variance Expense / Inventory)
│       ├── expense-reports/           # Employee T&E Reimbursements (Operating Expense / Accrued Reimbursements / Cash)
│       └── payroll-runs/              # Department Payroll Runs (Salaries Expense / Payroll Liabilities / Cash)
└── apps/
    ├── api/                           # IMMUTABLE (@tenon/api) — Standalone Hono runtime (PGlite or PostgreSQL)
    ├── web/                           # IMMUTABLE (@tenon/web) — 8 audited UI primitives + Factory Studio + Financial Statements + Outbox Monitor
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

## Quick Start

```bash
bun install
bun run dev:web          # Web shell + live PGlite kernel hosting all 5 modules
bun run dev:api          # Standalone Hono API server on port 3001
bun run tenon --help     # Module Factory CLI (scaffold / validate / fuzz)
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

## Contributing & License

- Read [CONTRIBUTING.md](./CONTRIBUTING.md) for immutable core boundaries, module authoring rules, and ADR versioning policy.
- Licensed under the [MIT License](./LICENSE).