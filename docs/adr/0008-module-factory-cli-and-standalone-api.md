# ADR-0008: Module Factory CLI (`@tenon/cli`) & Standalone API Runtime (`@tenon/api`)

- **Version:** 1.0.0
- **Status:** Accepted
- **Date:** 2026-12-18
- **Scope:** `@tenon/cli`, `@tenon/api`
- **Supersedes:** None

## Context

ADR-0002 and ADR-0005 established that every vertical ERP domain in `tenon` is packaged as an isolated 5-file declarative slice (`package.json`, `src/manifest.ts`, `src/seed.ts`, `src/index.ts`, `src/<id>.invariants.test.ts`) verified by `@tenon/sim-harness`. Hand-copying boilerplate across new modules introduces naming drift, invalid manifest cross-references, and untested state graphs—especially in autonomous AI agent loops and open-source community contributions.

At the same time, while `apps/web` embeds `@tenon/kernel` via Vite middleware for single-process browser demos, multi-surface deployments—including Tauri desktop (`apps/desktop`), Expo mobile (`apps/mobile`), webhook consumers, and containerized production stacks—need a standalone, CORS-enabled HTTP server runtime that boots instantaneously with zero external database setup (`PGlite`) and accepts a production PostgreSQL `KernelDatabase` without changing a single route handler.

## Decision

Introduce two decoupled workspace packages—`@tenon/cli` for deterministic module generation and verification, and `@tenon/api` for standalone HTTP serving—keeping vertical modules completely free of CLI or server boilerplate:

1. **Module Factory CLI (`@tenon/cli`, binary `tenon` in `packages/cli/`):**
   - Exposes a thin executable entrypoint (`src/bin.ts` mapped to bin `"tenon"`) over pure, testable programmatic command functions (`scaffoldModuleSlice` in `src/scaffold.ts`, and `validateManifestJson`, `formatModuleSummary`, `runCli` in `src/commands.ts`) with injectable `stdout`, `stderr`, and `cwd` so tests execute deterministically without spawning subprocesses:
     - `tenon scaffold <module-id> --name "<Name>" --entity "<Entity>" [--out <dir>]`: enforces kebab-case `module-id` and PascalCase `entityName`, generates a complete 5-file isolated vertical slice (`package.json`, `src/manifest.ts`, `src/seed.ts`, `src/index.ts`, `src/<id>.invariants.test.ts`) pre-configured with RBAC roles, states, transitions, double-entry ledger hooks, and `web`/`desktop`/`mobile` surface hints, and validates the generated manifest with `ModuleManifestSchema.parse()` before writing files to disk.
     - `tenon validate <path-to-json>`: parses and validates any JSON manifest file against `ModuleManifestSchema`, printing exact Zod issue paths (`path`, `message`) and returning a non-zero exit code on schema or cross-reference errors.
     - `tenon fuzz <path-to-json> [--runs 20] [--seed 20261218]`: loads and validates a manifest JSON file and executes `runModuleFuzzSuite()` directly against in-memory `PGlite`, printing deterministic invariant verification metrics (including ADR-0007's outbox and accounting-equation invariants) and exiting non-zero on any violation.
     - `tenon help` / `--help`: displays CLI usage and available subcommands.
   - Every scaffolded module immediately conforms to ADR-0005 isolation rules (zero custom SQL migrations, zero HTTP handlers, zero UI components) and passes `assertKernelInvariants()` on first run.
2. **Standalone API Server Runtime (`@tenon/api` in `apps/api/`):**
   - Provides a parameterized runtime factory (`createTenonApiRuntime` in `apps/api/src/bootstrap.ts`) and standalone Bun/Node HTTP entrypoint (`apps/api/src/server.ts`, exporting standard Web `fetch` and listening on `PORT ?? 3001`) wrapping `@tenon/kernel`'s `createKernelApp(...)`:
     - **Dual-Mode Storage (`"pglite" | "postgres"`):** defaults to zero-config in-memory `PGlite` via `createSimEnvironment(manifests)` for instant local startup and deterministic test runs, while cleanly accepting an injected `KernelDatabase` (`drizzle-orm/pg-core`) for durable production PostgreSQL deployments with identical HTTP and invariant semantics.
     - **Parameterized Module Registry & Kernel-Native Seeding:** registers vertical manifests explicitly via options rather than hardcoding domain logic into the server; optional `seedRecords` are initialized strictly through real `createRecord()` and `executeTransition()` calls so seeded environments start with valid audit trails, balanced General Ledger entries, and transactional outbox rows.
     - **Cross-Surface CORS & Runtime Introspection:** attaches CORS headers across `/api/*` for browser (`apps/web`), Tauri (`apps/desktop`), and Expo (`apps/mobile`) clients, and exposes `GET /api/runtime` returning registered modules, active database mode (`"pglite" | "postgres"`), and server uptime alongside all kernel endpoints (`/api/health`, `/api/modules`, `/api/ledger/trial-balance`, `/api/ledger/statements`, `/api/outbox`, `/api/periods`).

## Consequences

- Contributors and AI agents can scaffold, schema-validate, and property-fuzz new vertical ERP modules in seconds from the terminal or CI pipelines without copying boilerplate or risking kernel regressions.
- Multi-surface shells (ADR-0006) can target one live `@tenon/api` instance locally (`PGlite`) or in production (PostgreSQL + `pg-boss` outbox dispatch per ADR-0007) with zero module-specific server code.
- Because `runCli` and `createTenonApiRuntime` operate programmatically in-process, both CLI and API suites execute rapidly in Vitest without binding TCP ports or requiring external database daemons.
- Production authentication/OIDC middleware (replacing development `x-tenon-actor-*` headers) and PostgreSQL connection-pool lifecycle configuration remain explicit deployment boundaries to be specified in a future ADR.

## Verification

- CLI factory suite: `packages/cli/src/cli.test.ts` verifies `scaffoldModuleSlice` generates all 5 isolated files whose manifest passes `ModuleManifestSchema` and `runModuleFuzzSuite`, verifies `validateManifestJson` path diagnostics on malformed inputs, and verifies `runCli` exit codes across `validate`, `scaffold`, and `fuzz`.
- Standalone API suite: `apps/api/src/api.test.ts` verifies `createTenonApiRuntime` serves `/api/health`, `/api/runtime`, `/api/modules`, `/api/ledger/trial-balance`, CORS headers, and full CRUD + state transitions across multiple registered manifests.
- Executed continuously under `bun run lint`, `bun run typecheck`, and `bun run test:invariants`.

## Revision History

- `1.0.0` (2026-12-18): Initial accepted specification for Phase 3 module factory CLI (`@tenon/cli`) and standalone API server runtime (`@tenon/api`).
