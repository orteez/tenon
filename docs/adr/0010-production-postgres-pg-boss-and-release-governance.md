# ADR-0010: Production PostgreSQL 16 + `pg-boss` Runtime, Equity/Fixed-Asset Accounting & Release Governance

- **Version:** 1.0.0
- **Status:** Accepted
- **Date:** 2026-12-18
- **Scope:** `@tenon/api`, `packages/modules/capital-contributions`, `packages/modules/fixed-assets`, repository governance
- **Supersedes:** None

## Context

ADRs 0005, 0007, and 0008 established the multi-module vertical factory, transactional outbox (`PgBossLike`), live financial statements, CLI scaffolding, and standalone `@tenon/api` runtime. Moving `tenon` from an in-memory `PGlite` reference architecture to a production-ready, community-governed open-source ERP requires closing three remaining gaps:

1. **Production Database & Background Outbox Runtime:** Operators need a turnkey local production-parity PostgreSQL 16 stack, typed environment configuration, idempotent schema/account/period bootstrapping, a clean `pg-boss` adapter, and a non-overlapping outbox polling worker—without forcing extra runtime dependencies onto lightweight `PGlite` tests or breaking `@tenon/kernel` immutability.
2. **Complete Five-Class GAAP Chart of Accounts Coverage:** Prior to Phase 4, the 5 existing vertical modules exercised Assets (`1000`, `1200`, `1300`), Liabilities (`2100`, `2110`, `2200`, `2300`), Revenue (`4000`), and Expenses (`5200`, `6100`, `6200`), leaving permanent Equity (`3xxx`) and depreciable Fixed Assets with Contra-Asset accounts (`1500` / `1510`) unexercised by declarative vertical slices.
3. **Open-Source Release & Security Governance:** External contributors and self-hosting operators need clear vulnerability disclosure paths, versioned release notes, structured `ModuleManifest` proposal templates, and pull request verification checklists aligned with `tenon`'s Golden Rule.

## Decision

Standardize the production PostgreSQL 16 runtime contract, add two new isolated 5-file vertical slices completing the GAAP Balance Sheet, and formalize open-source governance across the repository:

1. **Dual-Mode `PGlite` / PostgreSQL 16 & `pg-boss` Outbox Polling Runtime (`apps/api/src/postgres.ts`, `docker-compose.yml`, `.env.example`):**
   - Provides `docker-compose.yml` running `postgres:16-alpine` on port `5432` with persistent volume `tenon_pgdata`, `pg_isready` health checks, and default local credentials (`tenon` / `tenon` / `tenon`), paired with `.env.example` documenting `PORT`, `DATABASE_URL`, `TENON_OUTBOX_POLL_MS`, `TENON_CORS_ORIGIN`, and `TENON_SEED_ON_START`.
   - Defines strictly-typed structural interfaces (`PgPoolLike`, `PgBossClientLike`) in `apps/api/src/postgres.ts` matching `pg.Pool` + `drizzle-orm/node-postgres` and `pg-boss` 1:1 without coupling core workspace builds to native driver binaries:
     - `DatabaseConfigSchema` (Zod) & `parseDatabaseConfig(env)` validate `DATABASE_URL` (optional `postgres://` or `postgresql://` URL; omitted selects zero-config `PGlite`), `TENON_OUTBOX_POLL_MS` (integer `>= 100`, default `5000`), `TENON_SEED_ON_START` (boolean, default `true`), and `TENON_CORS_ORIGIN` (default `"*"`).
     - `createPgBossAdapter(client)` adapts a real `pg-boss` client's `send(...)` method cleanly to `@tenon/kernel`'s `PgBossLike` contract, preserving `singletonKey` deduplication and `retryLimit`.
     - `startOutboxPoller({ db, boss, intervalMs, onDispatch?, onError? })` runs `dispatchPendingOutboxEvents` on a timer with an `inFlight` non-overlapping lock so slow broker calls can never trigger concurrent duplicate scans, exposing both `stop()` and a deterministic `tick()` hook for tests and graceful shutdown.
     - `bootstrapPostgresDatabase({ sqlExec, db, manifests, defaultPeriod? })` idempotently runs `bootstrapKernelSchema`, merges every registered manifest's `chartOfAccounts`, and ensures an open default fiscal period before serving traffic.
2. **Equity & Fixed-Asset Contra-Asset Vertical Slices (`packages/modules/capital-contributions/`, `packages/modules/fixed-assets/`):**
   - Both modules strictly follow ADR-0005's 5-file isolated slice contract (`package.json`, `src/manifest.ts`, `src/seed.ts`, `src/index.ts`, `src/<id>.invariants.test.ts`), writing zero SQL migrations, zero HTTP handlers, and zero UI screens.
   - **Capital Contributions (`@tenon/module-capital-contributions`):** Models equity issuances (`FOUNDER_COMMON`, `SEED_PREFERRED`, `SERIES_A_PREFERRED`) across `draft -> board_approved -> funded` (or `cancelled`) with `legal_counsel`, `board_member`, `treasurer`, and `finance_manager` roles. On `record_funding`, posts `DR 1000 Cash - Operating / CR 3000 Common Stock & Paid-In Capital`, funding the Equity section of the Balance Sheet directly through the declarative manifest.
   - **Fixed Assets (`@tenon/module-fixed-assets`):** Models capital equipment (`MACHINERY`, `COMPUTE_HARDWARE`, `VEHICLES`, `FACILITY_EQUIPMENT`) across `draft -> active -> depreciated -> disposed` (or `cancelled`) with `asset_custodian`, `accountant`, and `finance_manager` roles plus `desktop` barcode hardware bridge and `mobile` barcode/camera capture hints:
     - `capitalize` (`draft -> active`): `DR 1500 Property, Plant & Equipment / CR 1000 Cash - Operating`.
     - `record_depreciation` (`active -> depreciated`): `DR 6300 Depreciation Expense / CR 1510 Accumulated Depreciation`.
   - **Contra-Asset Accounting Without Kernel Special-Cases:** `1510 Accumulated Depreciation` is declared with `type: "asset"` and `normalBalance: "credit"`. Because `getFinancialStatements()` (`packages/kernel/src/reports.ts`) evaluates every `asset` account on its natural debit side (`debitCents - creditCents`), credits to `1510` render automatically as a negative contra-asset line that reduces `totalAssetsCents` by the exact amount `6300 Depreciation Expense` reduces `netIncomeCents` (`retainedEarningsCents`). The fundamental accounting equation (`Assets === Liabilities + Equity + Net Income`) therefore holds identically with zero kernel modifications.
3. **Open-Source Release & Community Governance (`SECURITY.md`, `CHANGELOG.md`, `.github/`):**
   - `SECURITY.md`: Publishes supported version policy, private GitHub Security Advisory disclosure workflow, immutable kernel security boundaries (double-entry GL, server-side RBAC, period locks/close, atomic outbox/audit trail), and production deployment hardening guidelines.
   - `CHANGELOG.md`: Maintains Keep a Changelog + Semantic Versioning release history covering Phases 1–4 (`0.1.0` through `0.4.0` and `Unreleased`).
   - `.github/ISSUE_TEMPLATE/bug_report.md` and `.github/ISSUE_TEMPLATE/new_module_proposal.md`: Standardize bug triage (including deterministic fuzz seeds) and guide contributors to design new vertical domains as complete `ModuleManifest` specifications (fields, line items, state machine, RBAC roles, and balanced `DR`/`CR` ledger hooks).
   - `.github/pull_request_template.md`: Enforces the mandatory CI gate checklist (`bun run lint`, `bun run typecheck`, `bun run test:invariants`, `bun run build:web`) and ADR sign-off whenever immutable core packages are modified.

## Consequences

- Self-hosters and teams can launch a durable PostgreSQL 16 + `pg-boss` deployment with `docker compose up -d` and environment configuration while keeping local development and CI fast and zero-config via `PGlite`.
- `tenon`'s 7-module ERP exercises all five GAAP account classes (`1xxx` Assets including contra-assets, `2xxx` Liabilities, `3xxx` Equity including `3000` Paid-In Capital and `3100` Retained Earnings, `4xxx` Revenue, and `5xxx`/`6xxx` Expenses) on one unified ledger.
- Community contributors and autonomous coding agents have clear, enforceable governance contracts for security disclosure, release tracking, module proposals, and PR verification.
- Production identity provider integration (OIDC/JWT verification middleware replacing development `x-tenon-actor-*` headers) and multi-tenant schema isolation remain explicit deployment concerns to be documented in future ADRs.

## Verification

- PostgreSQL/outbox runtime suite: `apps/api/src/postgres.test.ts` verifies `parseDatabaseConfig` (valid and invalid environment variables), `bootstrapPostgresDatabase` (idempotent schema/COA/period setup), `createPgBossAdapter`, and `startOutboxPoller` (non-overlapping tick guard and end-to-end dispatch of kernel outbox events).
- New vertical module invariant & fuzz suites:
  - `packages/modules/capital-contributions/src/capital-contributions.invariants.test.ts` (lifecycle, `DR 1000 / CR 3000`, RBAC, period locks, `runModuleFuzzSuite`).
  - `packages/modules/fixed-assets/src/fixed-assets.invariants.test.ts` (lifecycle, capitalization, contra-asset depreciation reducing net assets with `equationHolds === true`, RBAC, period locks, `runModuleFuzzSuite`).
- Full CI gate verified via `bun run lint`, `bun run typecheck`, `bun run test:invariants`, and `bun run build:web`.

## Revision History

- `1.0.0` (2026-12-18): Initial accepted specification for Phase 4 production PostgreSQL 16 + `pg-boss` runtime, Equity & Fixed-Asset contra-asset vertical modules, and open-source release governance.
