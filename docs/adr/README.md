# Architecture Decision Records (ADRs)

This directory holds versioned Architecture Decision Records for **tenon**. Because `tenon` is an open-source ERP and software module factory built around strict immutable invariants, architectural decisions are documented transparently and versioned alongside the code.

## Index

| ID | Title | Version | Status | Date |
| --- | --- | --- | --- | --- |
| [0001](./0001-immutable-kernel-and-double-entry-ledger.md) | Immutable Kernel & Double-Entry General Ledger | `1.0.0` | Accepted | 2026-12-17 |
| [0002](./0002-declarative-module-manifest-contract.md) | Declarative `ModuleManifest` Contract (`@tenon/manifest-sdk`) | `1.0.0` | Accepted | 2026-12-17 |
| [0003](./0003-deterministic-verification-harness.md) | Deterministic Verification Harness (`@tenon/sim-harness`) | `1.0.0` | Accepted | 2026-12-17 |
| [0004](./0004-manifest-driven-ui-primitives.md) | Manifest-Driven Renderer Shells & 8 Audited UI Primitives | `1.0.0` | Accepted | 2026-12-17 |
| [0005](./0005-multi-module-vertical-factory.md) | Multi-Module Vertical Factory & Shared Chart of Accounts | `1.0.0` | Accepted | 2026-12-17 |
| [0006](./0006-multi-surface-shells-and-factory-studio.md) | Multi-Surface Shells & Interactive Factory Studio | `1.0.0` | Accepted | 2026-12-17 |
| [0007](./0007-transactional-outbox-pg-boss-and-financial-statements.md) | Transactional Outbox (`pg-boss`) & Live Financial Statements | `1.0.0` | Accepted | 2026-12-18 |
| [0008](./0008-module-factory-cli-and-standalone-api.md) | Module Factory CLI (`@tenon/cli`) & Standalone API Runtime (`@tenon/api`) | `1.0.0` | Accepted | 2026-12-18 |
| [0009](./0009-immutable-reversals-and-period-close.md) | Immutable Reversing Entries & Permanent Period-End Close | `1.0.0` | Accepted | 2026-12-18 |
| [0010](./0010-production-postgres-pg-boss-and-release-governance.md) | Production PostgreSQL / `pg-boss` Runtime & Open-Source Release Governance | `1.0.0` | Accepted | 2026-12-18 |
| [0011](./0011-three-statement-cash-flow-and-reconciliation.md) | Three-Statement Cash Flow & Reconciliation Invariant | `1.0.0` | Accepted | 2026-12-18 |
| [0012](./0012-dynamic-openapi-and-nine-module-erp.md) | Dynamic OpenAPI 3.1 Specification & Nine-Module ERP Suite | `1.0.0` | Accepted | 2026-12-18 |
| [0013](./0013-trial-balance-account-ledger-and-coa-governance.md) | Trial Balance, Account Ledger Drill-Down, Debt-Financing Classification & CoA Governance | `1.0.0` | Accepted | 2026-12-19 |
| [0014](./0014-debt-financing-prepaids-and-eleven-module-erp.md) | Notes Payable, Prepaid Expenses & Eleven-Module ERP Suite | `1.0.0` | Accepted | 2026-12-19 |
| [0015](./0015-period-scoped-and-comparative-statements.md) | Period-Scoped & Comparative Financial Statements | `1.0.0` | Accepted | 2026-12-19 |
| [0016](./0016-straight-line-schedules-and-scheduled-transitions.md) | Straight-Line Schedules & the Scheduled-Transition Runner | `1.0.0` | Accepted | 2026-12-19 |

## Versioning & Lifecycle Policy

- **Numbering:** Monotonically increasing 4-digit prefix (`NNNN-short-title.md`).
- **Status:** `Proposed` → `Accepted` → (`Superseded by ADR-NNNN` | `Deprecated`).
- **Semantic Versioning:** Each ADR carries a `Version: MAJOR.MINOR.PATCH` header and a `Revision History` section:
  - `PATCH`: Typos or formatting clarifications without semantic change.
  - `MINOR`: Non-breaking additions (e.g., new optional manifest hints or examples).
  - `MAJOR`: Breaking architectural shifts—prefer superseding with a new ADR so historical context remains immutable.

## ADR Template

```markdown
# ADR-NNNN: <Title>

- **Version:** 1.0.0
- **Status:** Proposed
- **Date:** YYYY-MM-DD
- **Scope:** `@tenon/<package>`
- **Supersedes:** None

## Context
## Decision
## Consequences
## Verification
## Revision History
```
