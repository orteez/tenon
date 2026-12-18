## Summary

<!-- Describe what this PR changes and why. Link any related issues (e.g., Fixes #123). -->

## Scope of Change

Check all that apply:

- [ ] **Agent-Writable Vertical Slice** (`packages/modules/<module-id>/` — isolated 5-file `ModuleManifest` slice)
- [ ] **Immutable Core** (`packages/kernel/`, `packages/manifest-sdk/`, `packages/sim-harness/`)
- [ ] **CLI or Standalone API Runtime** (`packages/cli/`, `apps/api/`)
- [ ] **Renderer Shell** (`apps/web/`, `apps/desktop/`, `apps/mobile/`)
- [ ] **Documentation, ADRs, or Governance** (`docs/adr/`, `README.md`, `CHANGELOG.md`, `.github/`)

## Mandatory CI Gate Checklist

Every PR must pass the full deterministic verification gate locally before merge (see [`CONTRIBUTING.md`](../CONTRIBUTING.md)):

- [ ] `bun run lint` (`biome check .`) passes with zero errors or warnings
- [ ] `bun run typecheck` (`tsc --noEmit`) passes with zero errors
- [ ] `bun run test:invariants` (`vitest run --bail=1 --reporter=dot`) passes across all kernel, API, CLI, and module fuzz suites
- [ ] `bun run build:web` (`vite` production bundle) succeeds cleanly

## Immutable Core & Architecture Governance

- [ ] **ADR Requirement:** If this PR modifies `packages/kernel`, `packages/manifest-sdk`, `packages/sim-harness`, or renderer shells, a versioned ADR has been added or updated in [`docs/adr/`](../docs/adr/README.md) (or check N/A if immutable core was not modified: [ ] N/A).
- [ ] **Invariant Integrity:** `assertKernelInvariants()` and existing `fast-check` fuzz checks have **not** been weakened or bypassed.
- [ ] **Module Isolation:** Vertical modules under `packages/modules/*` contain zero custom SQL migrations, zero cross-module imports, zero custom HTTP handlers, and zero bespoke UI components.
- [ ] **Changelog / Docs:** User-facing changes are reflected in `CHANGELOG.md` (under `[Unreleased]`) when applicable.
