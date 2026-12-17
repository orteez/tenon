# ADR-0002: Declarative `ModuleManifest` Contract (`@tenon/manifest-sdk`)

- **Version:** 1.0.0
- **Status:** Accepted
- **Date:** 2026-12-17
- **Scope:** `@tenon/manifest-sdk`, `packages/modules/*`
- **Supersedes:** None

## Context

In traditional ERP codebases, adding a vertical workflow (e.g., Purchase Orders, Sales Orders, Inventory Transfers) requires hand-coding database migrations, REST endpoints, validation schemas, authorization checks, ledger posting glue, and UI screens. This surface area makes agent-generated modules brittle and hard to audit.

## Decision

Every vertical module is defined as a strictly validated, declarative `ModuleManifest` exported from an isolated slice under `packages/modules/<module-id>/` (3–5 files) using `defineModule()` from `@tenon/manifest-sdk`:

1. **Single Schema Contract (`ModuleManifestSchema`):**
   - Typed with TypeScript and validated at load time via Zod with cross-reference `superRefine` checks:
     - Exactly one initial state; terminal states cannot declare editable fields or outgoing transitions.
     - All transition source/target states, roles, guards, and surface columns must reference declared definitions.
     - Every ledger posting hook must declare at least one `debit` and one `credit` line referencing declared accounts.
2. **Deterministic Derived Computations (`computeDerivedFields`):**
   - Line-item multiplications (`quantity * unitPriceCents`) and record-level aggregates (`SUM(items.lineTotalCents)`) are declared in the manifest and computed deterministically by the SDK and kernel—never trusted from client input.
3. **Multi-Surface Hints (`surfaces.web`, `surfaces.desktop`, `surfaces.mobile`):**
   - Modules declare layout, columns, sections, shortcuts, hardware bridges, and offline queueable transitions purely as config.

## Consequences

- Agents can author or evolve complete ERP modules by editing a single typed manifest file without touching the kernel or UI shells.
- Structural mistakes (typos in field/state/role names, missing credit legs, terminal-state loops) fail fast at module load time before any database or UI code runs.
- Expressive custom business logic outside declarative guards/hooks requires extending `@tenon/manifest-sdk` via a versioned ADR rather than injecting ad-hoc callbacks into modules.

## Verification

- Verified by `packages/manifest-sdk/src/manifest-sdk.test.ts` and validated on every module import via `defineModule()`.

## Revision History

- `1.0.0` (2026-12-17): Initial accepted specification for Phase 1.
