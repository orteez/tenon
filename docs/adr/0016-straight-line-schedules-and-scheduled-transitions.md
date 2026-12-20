# ADR-0016: Straight-Line Schedules & the Scheduled-Transition Runner

- **Version:** 1.0.0
- **Status:** Accepted
- **Date:** 2026-12-19
- **Scope:** `@tenon/manifest-sdk`, `@tenon/kernel`, `@tenon/sim-harness`, `@tenon/api`, `@tenon/web`, `packages/modules/{prepaid-expenses,deferred-revenue,fixed-assets}`
- **Supersedes:** None

## Context

Prepaid amortization, ratable revenue recognition, and depreciation were single-step transitions posting a whole (or hand-entered) amount. Accrual accounting requires spreading them across fiscal periods, and ADR-0012/0014 flagged multi-period schedules as future work. The behaviour must stay declarative (ADR-0002) and deterministic (ADR-0003).

## Decision

1. **Manifest contract (`packages/manifest-sdk/src/schema.ts`):**
   - `LedgerAmountSource` gains `{ kind: "straight_line", totalField, installmentsField? | startField + endField }`. Installments are the integer field, or calendar months spanned (UTC, inclusive, min 1).
   - Transitions gain `schedule?: { cadence: "monthly"; completesTo?: string }`; scheduled transitions must be self-loops and `completesTo` must be a declared state.
2. **Engine (`packages/kernel/src/engine.ts`):** installment = `floor(total / n)`; the final installment takes the remainder so installments sum exactly to the total. "Posted so far" counts this record's non-reversed postings on the same account/side by the same transition. No remainder → `ScheduleCompleteError` (`SCHEDULE_COMPLETE`, 422). The final installment moves the record to `completesTo`.
3. **Runner (`packages/kernel/src/schedules.ts`):** `runScheduledTransitions(db, manifests, { periodId, actor, dryRun? })` posts at most one installment per record per fiscal period, dated at the period end, keyed `sched:{module}:{record}:{transition}:{period}`. Skips are reported, never thrown: `forbidden`, `already_posted_for_period`, `not_started` (period ends before the schedule start **or before the record's first ledger posting** — installments never precede the underlying payment), `period_locked`, `schedule_complete`, `error`. Exposed as `POST /api/schedules/run { periodId, dryRun? }`.
4. **Harness:** invariant #11 — a record that reached `completesTo` via its schedule (without reversals) posted exactly the total per straight-line account/side; the fuzzer treats schedule exhaustion as a guard failure.
5. **Module migrations:**
   - `prepaid-expenses`: `amortize` → `amortize_period` (coverage dates, completes to `amortized`).
   - `deferred-revenue`: `recognize_revenue` → `recognize_period` (service period, completes to `recognized`).
   - `fixed-assets`: `record_depreciation` + manual `periodDepreciationCents` → `depreciate_period` over `usefulLifeMonths` (zero salvage, completes to `depreciated`). `inServiceDate` does not gate the runner (installments variant has no start gate).
   - Seeds were re-expressed as repeated installments with identical final balances.
6. **Web:** a "Run schedules" panel on Financial Statements: period picker, dry-run preview with skip reasons, inline confirmation, then post and refresh.

## Consequences

- Month-end amortization is one idempotent, RBAC- and lock-aware call; re-running a period is a no-op.
- Metrics that sum a record's full amount (e.g. "In Recognition (Contract Value)") no longer equal remaining balances mid-schedule; remaining balances come from the ledger.
- Breaking for integrators calling the removed transition ids (`amortize`, `recognize_revenue`, `record_depreciation`).
- Daily cadence, salvage values, and declining-balance methods remain future additive work.

## Verification

- `packages/kernel/src/schedules.test.ts`: rounding, completion, `SCHEDULE_COMPLETE`, idempotency, dry run, all skip reasons including first-posting gating, reversal regrowth, deterministic order, HTTP route, fuzz.
- `packages/manifest-sdk/src/manifest-sdk.test.ts`: schema validation rules.
- Module invariant suites for the three migrated modules; `apps/web/src/server/kernel-workflow.test.ts` runs schedules on the dev-shell monthly periods.

## Revision History

- `1.0.0` (2026-12-19): Initial accepted specification for Phase 7.
