# Contributing to tenon

Thank you for contributing to **tenon**. Every human contributor and AI coding agent follows the same Golden Rule:

> **Make the core invariants immutable, treat every feature and UI as disposable agent-generated config, and gate every change on deterministic verification.**

## Architectural Boundaries

| Area | Mutability | Rules |
| --- | --- | --- |
| `packages/kernel` | **Immutable Core** | Changes require a versioned ADR in `docs/adr/` and full invariant suite sign-off. |
| `packages/manifest-sdk` | **Immutable Core** | Breaking schema changes require semver bump + ADR. |
| `packages/sim-harness` | **Immutable Core** | Never weaken `assertKernelInvariants()` or fuzzer checks to make a module pass. |
| `apps/web`, `apps/desktop`, `apps/mobile` | **Immutable Shells** | Render strictly from `ModuleManifest` via the 8 audited UI primitives. No per-module screens or business logic. |
| `packages/modules/*` | **Agent-Writable Slices** | Isolated 3–5 file vertical modules defining a `ModuleManifest`, optional seed data, and invariant fuzz tests. |

## Mandatory CI Gate

Before opening a pull request or committing to `main`, all checks must pass locally:

```bash
bun run lint             # biome check .
bun run typecheck        # tsc --noEmit
bun run test:invariants  # vitest run --bail=1 --reporter=dot
bun run build:web        # vite production bundle check
```

Or run the combined gate:

```bash
bun run ci && bun run build:web
```

## Architecture Decision Records (ADRs)

All architectural changes affecting the kernel, manifest contract, verification harness, or renderer shells **must** be documented in [`docs/adr/`](./docs/adr/README.md):

1. Copy the template in [`docs/adr/README.md`](./docs/adr/README.md) with the next sequential 4-digit ID (`NNNN-kebab-title.md`).
2. Assign an explicit semantic `Version` (`1.0.0` for initial accepted decisions) and `Status` (`Proposed`, `Accepted`, `Superseded`, or `Deprecated`).
3. Never rewrite history on an accepted ADR—either bump its version with a changelog note for clarifications or supersede it with a new numbered ADR.
