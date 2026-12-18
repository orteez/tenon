---
name: Bug Report
about: Report a bug, invariant violation, or unexpected behavior in tenon
title: "[Bug]: "
labels: ["bug", "triage"]
assignees: []
---

## Summary

A clear and concise description of what went wrong.

## Affected Area

Select the primary area affected:

- [ ] `@tenon/kernel` (Immutable Core — ledger, RBAC, transitions, outbox, HTTP)
- [ ] `@tenon/manifest-sdk` (Manifest schema & derived computations)
- [ ] `@tenon/sim-harness` (PGlite simulation, invariants, fuzzer)
- [ ] `@tenon/cli` (Module Factory CLI)
- [ ] `@tenon/api` (Standalone API / PostgreSQL runtime)
- [ ] Renderer Shell (`apps/web`, `apps/desktop`, `apps/mobile`)
- [ ] Vertical Module (`packages/modules/<module-id>`)

## Reproduction Steps

1. Run `...`
2. Trigger action / API request `...`
3. Observe error `...`

If this failure was caught by `runModuleFuzzSuite()` / `fast-check`, please include the **exact seed** and counterexample path:

```text
Seed:
Counterexample:
```

## Expected Behavior

What you expected to happen (including any expected ledger posting, RBAC denial, or HTTP status code).

## Actual Behavior & Logs

Paste the exact error message, stack trace, or `InvariantViolationError` output:

```text
Paste logs here
```

## Environment

- **OS:** (e.g., macOS 15, Ubuntu 24.04)
- **Runtime:** (e.g., Bun 1.2.14 / Node 22.x)
- **Database Mode:** (`pglite` / `postgres` 16)
- **Commit / Version:** (e.g., `v0.4.0` or git SHA)

## Security Check

- [ ] I confirm this is **not** a security vulnerability (security issues must be reported privately per [`SECURITY.md`](../../SECURITY.md)).
