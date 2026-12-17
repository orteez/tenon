# tenon

Open-source, AI-forward ERP & Software Module Factory.

> **Golden Rule:** Make the core invariants immutable, treat every feature and UI as disposable agent-generated config, and gate every change on deterministic verification.

## Monorepo Layout

```
├── docs/adr/                     # Versioned Architecture Decision Records (ADRs)
├── packages/
│   ├── kernel/                   # IMMUTABLE (@tenon/kernel) — Double-entry GL, RBAC, period locks, transition runner, audit log, Hono router
│   ├── manifest-sdk/             # IMMUTABLE (@tenon/manifest-sdk) — ModuleManifest TypeScript types, Zod validators, derived computations
│   ├── sim-harness/              # IMMUTABLE (@tenon/sim-harness) — PGlite simulation env, assertKernelInvariants(), fast-check fuzzer
│   └── modules/
│       └── purchase-orders/      # AGENT-WRITABLE (@tenon/module-purchase-orders) — First vertical wedge module
└── apps/
    └── web/                      # IMMUTABLE (@tenon/web) — React + Vite + Tailwind + TanStack Table/Query shell rendering 8 audited UI primitives
```

## Architecture Decision Records

All core invariants and architectural contracts are versioned in [`docs/adr/`](./docs/adr/README.md):

- [ADR-0001](./docs/adr/0001-immutable-kernel-and-double-entry-ledger.md) (`v1.0.0`): Immutable Kernel & Double-Entry General Ledger
- [ADR-0002](./docs/adr/0002-declarative-module-manifest-contract.md) (`v1.0.0`): Declarative `ModuleManifest` Contract (`@tenon/manifest-sdk`)
- [ADR-0003](./docs/adr/0003-deterministic-verification-harness.md) (`v1.0.0`): Deterministic Verification Harness (`@tenon/sim-harness`)
- [ADR-0004](./docs/adr/0004-manifest-driven-ui-primitives.md) (`v1.0.0`): Manifest-Driven Renderer Shells & 8 Audited UI Primitives

## Quick Start

```bash
bun install
bun run dev:web
```

`apps/web` embeds a live `@tenon/kernel` Hono router backed by in-memory PostgreSQL (`PGlite`) and renders installed modules purely from their `ModuleManifest` via the 8 audited UI primitives (`MetricStrip`, `CollectionView`, `RecordDetail`, `StateActionBar`, `LineItemEditor`, `DiffApprovalCard`, `CaptureInput`, `AuditTimeline`).

## CI Gate

Every change is gated on deterministic verification (enforced locally and via [`.github/workflows/ci.yml`](./.github/workflows/ci.yml)):

```bash
bun run lint             # biome check .
bun run typecheck        # tsc --noEmit
bun run test:invariants  # vitest run --bail=1 --reporter=dot
bun run build:web        # vite production bundle
```

Or run the full local gate in one command:

```bash
bun run ci && bun run build:web
```

## Contributing & License

- Read [CONTRIBUTING.md](./CONTRIBUTING.md) for immutable core boundaries, module authoring rules, and ADR versioning policy.
- Licensed under the [MIT License](./LICENSE).