# ADR-0006: Multi-Surface Immutable Shells & Factory Studio

- **Version:** 1.0.0
- **Status:** Accepted
- **Date:** 2026-12-17
- **Scope:** `apps/web`, `apps/desktop`, `apps/mobile`, `@tenon/manifest-sdk`
- **Supersedes:** None

## Context

Extending ADR-0004 beyond a single browser UI introduces desktop hardware integration (USB barcode scanners, warehouse scales, receipt printers), field/warehouse mobile workflows over intermittent connectivity, and interactive manifest authoring. If desktop or mobile apps embed module-specific screens, unrestricted device access, or ad-hoc offline retry loops, they violate the tenon Golden Rule and risk duplicate General Ledger postings or RBAC drift.

## Decision

All client surfaces are implemented as three immutable, module-agnostic shells driven exclusively by `ModuleManifest.surfaces` (`surfaces.web`, `surfaces.desktop`, `surfaces.mobile`), with `@tenon/kernel` remaining the single source of truth for validation, authorization, state transitions, and double-entry posting:

1. **Web Shell & Interactive Factory Studio (`apps/web`):**
   - Renders every registered module using the 8 audited UI primitives configured by `surfaces.web` (ADR-0004).
   - Embeds **Factory Studio** (`apps/web/src/studio/FactoryStudio.tsx`), an in-browser manifest authoring workbench that loads any installed `ModuleManifest` as a template, validates live JSON edits against `ModuleManifestSchema.safeParse()` with exact Zod path diagnostics, renders a visual **State & GL Blueprint** (states, guards, roles, and DR/CR ledger hooks), and drives a **Live Primitive Preview** by synthesizing sample records through `computeDerivedFields()` into `MetricStrip` and `CollectionView`.
2. **Desktop Shell & Capability-Gated Hardware Bridge (`apps/desktop`):**
   - Wraps the built `apps/web/dist` bundle inside a Tauri v2 native container (`apps/desktop/src-tauri/tauri.conf.json`, `Cargo.toml`, `src/main.rs`) exposing minimal Rust command hooks (`scan_barcode`, `read_scale_grams`, `print_receipt`).
   - Enforces least-privilege peripheral access in `apps/desktop/src/hardware-bridge.ts` via `createManifestHardwareBridge(manifest, adapter)`: every call checks `manifest.surfaces.desktop?.hardwareBridges` (`"barcode" | "scale" | "receipt_printer"`) and throws a typed `HardwareCapabilityError` if a module attempts to invoke an undeclared device.
   - Reads keyboard bindings from `surfaces.desktop.shortcuts` and formats deterministic printable receipts (`formatReceiptPayload`) purely from manifest detail sections and fields. A `MockHardwareBridge` adapter allows deterministic testing without physical USB hardware.
3. **Mobile Shell & Idempotent Offline Intent Queue (`apps/mobile`):**
   - Provides an immutable Expo shell (`apps/mobile/app.json`) backed by a local SQLite **Offline Intent Queue** (`apps/mobile/src/sqlite-store.ts`, `apps/mobile/src/offline-queue.ts`). The storage layer targets an `ExpoSqliteLike` adapter interface so production builds run on `expo-sqlite` while CI executes deterministically with `createInMemoryIntentStore()`.
   - Strictly enforces `manifest.surfaces.mobile?.offlineQueueableTransitions`: attempting to enqueue any transition not explicitly declared as offline-safe (such as cash disbursements or final approvals) is rejected locally with `OfflineNotAllowedError`. Allowed field transitions (e.g., `receive` on `purchase-orders`, `flag_dispute` on `sales-invoices`, `submit_review` on `inventory-adjustments`) are queued with a unique `idempotencyKey` (`mob_<uuid>`).
   - `flushQueue(transport)` replays pending intents in FIFO order against `@tenon/kernel` with actor headers and `idempotencyKey`:
     - `2xx` responses mark the intent `synced`; duplicate replays are neutralized by `@tenon/kernel`'s unique `journal_entries.idempotency_key` constraint so the GL can never double-post.
     - Deterministic `4xx` kernel rejections (`403 RBAC_DENIED`, `409 INVALID_STATE_TRANSITION`, `422 GUARD_VIOLATION`) mark the intent `rejected` with the kernel error code and message to prevent infinite retry loops; `423 PERIOD_LOCKED` is flagged retryable/deferred so operators can flush once the fiscal period reopens.
     - Transient network or `5xx` errors keep the intent `pending` with an incremented `attempts` counter for safe subsequent replay.

## Consequences

- Adding a single declarative `ModuleManifest` immediately unlocks Web, Desktop (with capability-gated hardware & shortcuts), Mobile (with safe offline queueing), and interactive Factory Studio authoring without writing platform-specific module code.
- Peripheral capabilities and offline write permissions are auditable directly in the module manifest and enforced programmatically by the shells and kernel.
- Full native mobile UI rendering and OS-specific USB/Bluetooth driver bindings remain decoupled behind the `HardwareBridgeAdapter` and `ExpoSqliteLike` interfaces, keeping verification fast and deterministic in Node/Bun CI.

## Verification

- Web & Factory Studio: `bun run build:web`, `apps/web/src/server/kernel-workflow.test.ts`, and Biome lint/a11y checks.
- Desktop Hardware Bridge: `apps/desktop/src/hardware-bridge.test.ts` (verifies declared capability access, `HardwareCapabilityError` on undeclared bridges, shortcut lookup, and manifest-driven receipt formatting).
- Mobile Offline Intent Queue: `apps/mobile/src/offline-queue.test.ts` (verifies `OfflineNotAllowedError` enforcement, offline FIFO replay against live `@tenon/kernel` + `PGlite`, idempotent duplicate replay protection, `403`/`423` rejection handling, and `assertKernelInvariants()`).

## Revision History

- `1.0.0` (2026-12-17): Initial accepted specification for Phase 2 multi-surface shells and Factory Studio.
