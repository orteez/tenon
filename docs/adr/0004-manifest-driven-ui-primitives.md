# ADR-0004: Manifest-Driven Renderer Shells & 8 Audited UI Primitives

- **Version:** 1.0.0
- **Status:** Accepted
- **Date:** 2026-12-17
- **Scope:** `apps/web`, `apps/desktop`, `apps/mobile`
- **Supersedes:** None

## Context

Hand-coding bespoke frontend screens per ERP module creates sprawling UI debt, duplicates state-machine/authorization logic in client code, and leads to inconsistent UX across modules and platforms.

## Decision

Client shells (`apps/web`, and future `apps/desktop` and `apps/mobile`) are immutable renderers containing **zero module-specific screens or business logic**:

1. **8 Audited UI Primitives:**
   - `CollectionView` (TanStack Table, dynamic columns/search/state filters/record creation)
   - `RecordDetail` (sectioned fields gated by `state.editableFields`)
   - `StateActionBar` (outgoing transitions, RBAC indicators, GL tags, reason prompts)
   - `LineItemEditor` (embedded line relations gated by `state.editableRelations`)
   - `DiffApprovalCard` (approval gates triggered by `requiresApprovalDiff`)
   - `CaptureInput` (quick SKU/barcode line item capture)
   - `MetricStrip` (manifest-declared counts and monetary sums)
   - `AuditTimeline` (append-only audit history with inline balanced DR/CR journal entries)
2. **Kernel-Authoritative Enforcement:**
   - The UI shell surfaces RBAC and period-lock hints for clarity, while the kernel API remains the sole authority—every mutation and transition goes through `@tenon/kernel` via TanStack Query.
3. **Zero-Setup Local Kernel Dev Mode:**
   - `apps/web` embeds a Vite dev middleware hosting `@tenon/kernel` + `PGlite` so contributors can run `bun run dev:web` and exercise live PostgreSQL transactions, RBAC checks, and double-entry postings immediately.

## Consequences

- Adding a new vertical module automatically yields a full, accessible, consistent web experience with zero frontend edits.
- Visual polish, keyboard navigation, and design tokens are maintained once in the immutable primitives and benefit every module simultaneously.

## Verification

- Verified by `bun run build:web`, `apps/web/src/server/kernel-workflow.test.ts`, and `bun run lint` (including Biome accessibility rules).

## Revision History

- `1.0.0` (2026-12-17): Initial accepted specification for Phase 1.
