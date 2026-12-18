# ADR-0012: Dynamic OpenAPI 3.1.0 Spec Generation, Catalog Export & Nine-Module ERP Suite

- **Version:** 1.0.0
- **Status:** Accepted
- **Date:** 2026-12-18
- **Scope:** `@tenon/api`, `@tenon/cli`, `packages/modules/deferred-revenue`, `packages/modules/vendor-credits`
- **Supersedes:** None

## Context

By Phase 4 (ADRs 0008 and 0010), `tenon` provided a standalone `@tenon/api` runtime, the `@tenon/cli` module factory (`scaffold`, `validate`, `fuzz`), production PostgreSQL 16 + `pg-boss` support, and a 7-module ERP covering all five GAAP account classes. Two practical gaps remained for integrators, SDK authors, and operators evaluating real-world ERP breadth:

1. **Machine-Readable API & Module Catalog Contracts:** Because `createKernelApp` generates module routes dynamically from registered `ModuleManifest` definitions, maintaining hand-written OpenAPI YAML files creates inevitable schema drift. External API clients, code generators, and developer portals need a live OpenAPI `3.1.0` specification derived directly from the active manifest registry, and CLI automation needs a structured catalog summary export helper.
2. **Core Accrual & Vendor-Adjustment Workflows:** Real-world B2B SaaS and supply-chain operations routinely require two foundational subledger workflows not yet demonstrated by the 7-module suite:
   - **Deferred Revenue (ASC 606 / Contract Liability):** Collecting customer prepayments into a liability account (`2300 Deferred Revenue`) before recognizing revenue (`4000 Revenue`) over the service period.
   - **Vendor Credits (Purchase Returns & Rebates):** Applying supplier credit memos against Accounts Payable (`2100`) and Inventory (`1300`) with approval gating and safe draft voiding.

Per ADR-0001 and ADR-0005 governance, both capabilities must require zero changes to `@tenon/kernel`'s double-entry engine and zero hand-written SQL migrations, HTTP handlers, or UI pages for the new vertical modules.

## Decision

Add runtime-generated OpenAPI `3.1.0` specification support, a CLI module catalog summary helper, and two isolated 5-file vertical modules expanding `tenon` to a 9-module ERP suite:

1. **Dynamic OpenAPI `3.1.0` Spec Generation (`apps/api/src/openapi.ts`, `GET /api/openapi.json`):**
   - Implements and exports `generateOpenApiSpec(manifests: readonly ModuleManifest[], opts?: { title?: string; version?: string; serverUrl?: string })` in pure, zero-dependency strict TypeScript.
   - Emits a valid OpenAPI `3.1.0` JSON document containing:
     - **Core Kernel & Runtime Paths:** Mirrors `packages/kernel/src/http.ts` and `@tenon/api`, covering `/api/health`, `/api/runtime`, `/api/modules`, `/api/ledger/trial-balance`, `/api/ledger/statements`, `/api/ledger/cash-flow`, `/api/ledger/entries`, `/api/ledger/entries/{entryId}/reverse`, `/api/periods`, `/api/periods/{periodId}`, `/api/periods/{periodId}/close`, `/api/outbox`, `/api/outbox/dispatch`, and `/api/openapi.json`.
     - **Dynamic Per-Module Paths:** Generates record collection (`GET`/`POST /api/modules/{moduleId}/records`), record detail/update (`GET`/`PATCH /api/modules/{moduleId}/records/{recordId}`), and workflow transition (`POST /api/modules/{moduleId}/records/{recordId}/transitions/{transitionId}`) routes directly from each registered `ModuleManifest`.
     - **Manifest-Derived Component Schemas:** Synthesizes JSON Schema definitions for each module's fields, line items, states, and transitions without manual duplication or drift.
   - Exposed live via `GET /api/openapi.json` on the API runtime so client generators and documentation tools always inspect the exact mounted module registry.
2. **CLI Module Catalog Summary Helper (`packages/cli/src/export-schema.ts`):**
   - Adds and exports `buildModuleCatalogSummary(manifests: readonly ModuleManifest[])`, producing structured, machine-readable catalog metadata for each manifest: `id`, `entityName`, `tableName`, `version`, `states`, transition count, ledger-posting transition count, referenced Chart of Accounts codes, field count, and declared surface hints.
   - Keeps all existing `@tenon/cli` commands (`scaffold`, `validate`, `fuzz`, `help`) and exports intact.
3. **Two New Isolated 5-File Vertical Modules — 9-Module ERP Suite:**
   - Both modules strictly follow ADR-0005's isolated 5-file slice contract (`package.json`, `src/manifest.ts`, `src/seed.ts`, `src/index.ts`, `src/<id>.invariants.test.ts`), with zero custom SQL migrations, zero custom HTTP handlers, and zero custom UI screens.
   - **Deferred Revenue (`@tenon/module-deferred-revenue`, `packages/modules/deferred-revenue/`):**
     - Manifest: `deferredRevenueManifest` (`id: "deferred-revenue"`, `entityName: "DeferredRevenue"`, `tableName: "deferred_revenue"`).
     - Chart of Accounts: `1000` (Cash, asset), `2300` (Deferred Revenue, liability), `4000` (Revenue, revenue).
     - States: `draft`, `collected`, `recognized`, `cancelled`.
     - Key Transitions:
       - `collect_upfront` (`draft -> collected`): `DR 1000 Cash / CR 2300 Deferred Revenue`.
       - `recognize_revenue` (`collected -> recognized`): `DR 2300 Deferred Revenue / CR 4000 Revenue`.
       - `cancel` (`draft -> cancelled`): non-posting cancellation.
     - Seed & Surfaces: Includes web, desktop, and mobile surface hints, role-gated transitions, and 3 B2B SaaS contract seed records (`recognized`, `collected`, and `draft`).
   - **Vendor Credits (`@tenon/module-vendor-credits`, `packages/modules/vendor-credits/`):**
     - Manifest: `vendorCreditsManifest` (`id: "vendor-credits"`, `entityName: "VendorCredit"`, `tableName: "vendor_credits"`).
     - Chart of Accounts: `2100` (Accounts Payable, liability), `1300` (Inventory, asset).
     - States: `draft`, `pending_approval`, `applied`, `voided`.
     - Key Transitions:
       - `submit` (`draft -> pending_approval`) and `return_draft` (`pending_approval -> draft`).
       - `apply_credit` (`pending_approval -> applied`): `DR 2100 Accounts Payable / CR 1300 Inventory`.
       - `void_credit` (`draft -> voided`): non-posting void.
     - Seed & Surfaces: Includes web, desktop, and mobile surface hints, role-gated transitions, and 2 seed records (`pending_approval` and `draft`).

### Consolidated 9-Module ERP Chart of Accounts Coverage

| Module | Package | Primary Account Codes | Domain |
| --- | --- | --- | --- |
| Purchase Orders | `@tenon/module-purchase-orders` | `1000`, `1300`, `2100`, `2110` | Procure-to-Pay |
| Sales Invoices | `@tenon/module-sales-invoices` | `1000`, `1200`, `4000` | Order-to-Cash |
| Inventory Adjustments | `@tenon/module-inventory-adjustments` | `1300`, `5200` | Cycle-Count & Shrinkage |
| Expense Reports | `@tenon/module-expense-reports` | `1000`, `2120`, `6100` | Employee T&E |
| Payroll Runs | `@tenon/module-payroll-runs` | `1000`, `2200`, `6200` | Compensation & Payroll |
| Capital Contributions | `@tenon/module-capital-contributions` | `1000`, `3000` | Equity & Financing |
| Fixed Assets | `@tenon/module-fixed-assets` | `1000`, `1500`, `1510`, `6300` | CapEx & Contra-Asset Depreciation |
| Deferred Revenue | `@tenon/module-deferred-revenue` | `1000`, `2300`, `4000` | Contract Liability & ASC 606 Recognition |
| Vendor Credits | `@tenon/module-vendor-credits` | `2100`, `1300` | Supplier Credit Memos & AP Offsets |

## Consequences

- External integrators, SDK generators, and documentation tooling can fetch an always-accurate OpenAPI `3.1.0` contract from `GET /api/openapi.json` with zero manual YAML maintenance and zero extra runtime dependencies.
- CLI and CI automation can emit compact manifest catalog inventories via `buildModuleCatalogSummary()` for governance dashboards, release notes, or compatibility checks.
- `tenon`'s 9-module ERP now demonstrates accrual revenue deferral (`collect_upfront` + `recognize_revenue`) and AP/inventory credit adjustments (`apply_credit` + `void_credit`) cleanly on the unified General Ledger and three-statement reporting stack (including operating cash inflow from upfront deferred revenue collections per ADR-0011).
- Multi-period automated revenue recognition schedules (amortizing a `DeferredRevenue` contract across multiple fiscal periods automatically) and OpenAPI response example payloads remain clean additive enhancements for future ADRs.

## Verification

- OpenAPI & CLI catalog suite (`apps/api/src/openapi.test.ts`): Verifies OpenAPI `3.1.0` version, core kernel endpoints (including `/api/ledger/cash-flow`, `/api/periods/{periodId}/close`, and `/api/openapi.json`), dynamic module routes, and manifest-derived component schemas.
- New vertical module invariant and fuzz suites:
  - `packages/modules/deferred-revenue/src/deferred-revenue.invariants.test.ts`: Verifies `draft -> collected -> recognized` lifecycle, `cancel`, RBAC denial, period lock rejection, seed replay + `assertKernelInvariants()`, and deterministic `fast-check` fuzzing (`seed: 20261224`).
  - `packages/modules/vendor-credits/src/vendor-credits.invariants.test.ts`: Verifies `draft -> pending_approval -> draft -> pending_approval -> applied` lifecycle, `void_credit`, RBAC denial, period lock rejection, seed replay + `assertKernelInvariants()`, and deterministic `fast-check` fuzzing (`seed: 20261225`).
- Full CI gate verified via `bun run lint`, `bun run typecheck`, `bun run test:invariants`, and `bun run build:web`.

## Revision History

- `1.0.0` (2026-12-18): Initial accepted specification for Phase 5 dynamic OpenAPI `3.1.0` generation, `buildModuleCatalogSummary` CLI export helper, and the 9-module ERP suite (`@tenon/module-deferred-revenue` and `@tenon/module-vendor-credits`).
