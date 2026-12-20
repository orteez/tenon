# ADR-0014: Notes Payable, Prepaid Expenses & Eleven-Module ERP Suite

- **Version:** 1.0.0
- **Status:** Accepted
- **Date:** 2026-12-19
- **Scope:** `packages/modules/notes-payable`, `packages/modules/prepaid-expenses`, `@tenon/api`, `@tenon/web`, `@tenon/cli`
- **Supersedes:** None

## Context

The nine-module suite (ADR-0012) covered equity financing but not debt financing, and covered contract liabilities (deferred revenue) but not their asset-side mirror (prepaid expenses). Both are needed to exercise every cash-flow category and the accrual-basis asset/expense timing on the shared General Ledger.

## Decision

Add two isolated 5-file vertical modules following ADR-0002/0005:

1. **`@tenon/module-notes-payable`** — term loans, lines of credit, equipment and bridge notes.
   - Accounts: `1000` Cash - Operating, `2400` Notes Payable (liability), `6500` Interest Expense.
   - States: `draft`, `active`, `repaid`, `cancelled`. Principal is the sum of the `tranches` line-item relation.
   - Transitions: `fund_loan` (`draft → active`, `DR 1000 / CR 2400`); `pay_interest` (`active → active` self-loop, `DR 6500 / CR 1000`, a separate entry so interest stays operating per ADR-0013); `repay_loan` (`active → repaid`, `DR 2400 / CR 1000` principal only); `cancel` (non-posting, reason required).
   - Roles: `loan_officer`, `treasurer`, `finance_manager`. Three seeds; fuzz seed `20261226`.
2. **`@tenon/module-prepaid-expenses`** — insurance, software subscriptions, and prepaid rent.
   - Accounts: `1000` Cash - Operating, `1400` Prepaid Expenses (asset), `6400` Insurance & Subscriptions Expense.
   - States: `draft`, `prepaid`, `amortized`, `cancelled`. Amount is the sum of line items.
   - Transitions: `pay_upfront` (`draft → prepaid`, `DR 1400 / CR 1000`, operating outflow); `amortize` (`prepaid → amortized`, `DR 6400 / CR 1400`, non-cash); `cancel` (non-posting, reason required).
   - Roles: `ap_clerk`, `treasurer`, `accountant`, `finance_manager`. Three seeds; fuzz seed `20261227`.
3. **Registration:** both modules are wired into the standalone API registry (`createDefaultModuleRegistry`), the web kernel middleware, the Vite/tsconfig/Vitest aliases, and the CLI `DEFAULT_MODULE_MANIFESTS`.

### Consolidated Eleven-Module Chart of Accounts Additions

| Module | Package | Primary Account Codes | Domain |
| --- | --- | --- | --- |
| Notes Payable | `@tenon/module-notes-payable` | `1000`, `2400`, `6500` | Debt Financing & Interest |
| Prepaid Expenses | `@tenon/module-prepaid-expenses` | `1000`, `1400`, `6400` | Prepaid Assets & Amortization |

`tenon coa` reports 20 accounts across 11 modules with zero conflicts.

## Consequences

- All three cash-flow activity categories are now exercised by first-party modules (operating, investing via fixed assets, financing via equity and debt).
- Multi-period amortization schedules (straight-line prepaid amortization and loan amortization tables across fiscal periods) remain additive future work; today `amortize` and `repay_loan` are single-step.

## Verification

- `packages/modules/notes-payable/src/notes-payable.invariants.test.ts` and `packages/modules/prepaid-expenses/src/prepaid-expenses.invariants.test.ts`: lifecycle, RBAC denial, period-lock rejection, non-posting cancel, seed replay + `assertKernelInvariants()`, deterministic `fast-check` fuzzing. The prepaid suite also asserts `pay_upfront` is an operating outflow and `amortize` moves no cash.
- `apps/api/src/api.test.ts`: registry of 11 modules, OpenAPI paths for both modules.
- Full CI gate: `bun run ci && bun run build:web`.

## Revision History

- `1.0.0` (2026-12-19): Initial accepted specification for Phase 6.
