# ADR-0003: Deterministic Verification Harness (`@tenon/sim-harness`)

- **Version:** 1.0.0
- **Status:** Accepted
- **Date:** 2026-12-17
- **Scope:** `@tenon/sim-harness`
- **Supersedes:** None

## Context

Unit tests with mocked repositories miss SQL constraint bugs, transaction rollback edge cases, RBAC bypasses, and ledger imbalances arising from unexpected state transition interleavings. At the same time, requiring an external PostgreSQL daemon slows down CI and local agent loops.

## Decision

Every module and kernel change is gated on `@tenon/sim-harness`, combining in-memory PostgreSQL (`@electric-sql/pglite`), `Vitest`, and `fast-check` property-based stateful fuzzing:

1. **Real PostgreSQL Execution (`createSimEnvironment`):**
   - Boots an in-memory `PGlite` instance with the authoritative `KERNEL_SCHEMA_SQL` DDL, manifest Chart of Accounts, and open fiscal period, with fast `TRUNCATE ... CASCADE` resets between fuzz runs.
2. **Global Invariant Oracle (`assertKernelInvariants`):**
   - Verified after **every single step** in every fuzz sequence:
     - Per-transaction `SUM(debits) === SUM(credits)` with `>= 2` positive integer lines.
     - Global ledger `SUM(debits) === SUM(credits)`.
     - Valid manifest states and contiguous, RBAC-valid `audit_logs` chains from initial state to current state.
     - Optimistic `version` monotonicity (`version === 1 + updates + transitions`).
3. **Stateful Fuzzing (`runModuleFuzzSuite`):**
   - Generates arbitrary sequences of creates, edits, transitions, unauthorized actors, empty/invalid payloads, and fiscal period lock/unlock toggles using a deterministic seed, asserting exact `KernelError` subclasses and full rollback atomicity on every rejected operation.
4. **Mandatory CI Gate:**
   - `bun run lint` (`biome check .`)
   - `bun run typecheck` (`tsc --noEmit`)
   - `bun run test:invariants` (`vitest run --bail=1 --reporter=dot`)

## Consequences

- Bugs in state graphs, guards, RBAC rules, or double-entry hooks surface deterministically in seconds without external database dependencies.
- Reproducible seeds allow contributors and agents to replay exact failing counterexamples locally.

## Verification

- Exercised on every PR and push to `main` via `.github/workflows/ci.yml` and `packages/modules/purchase-orders/src/purchase-orders.invariants.test.ts`.

## Revision History

- `1.0.0` (2026-12-17): Initial accepted specification for Phase 1.
