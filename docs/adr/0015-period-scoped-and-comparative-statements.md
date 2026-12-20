# ADR-0015: Period-Scoped & Comparative Financial Statements

- **Version:** 1.0.0
- **Status:** Accepted
- **Date:** 2026-12-19
- **Scope:** `@tenon/kernel`, `@tenon/api`, `@tenon/web`
- **Supersedes:** None

## Context

Through ADR-0013 every report was all-time: the Income Statement, Balance Sheet, Statement of Cash Flows, and Trial Balance summed the entire ledger. Fiscal periods existed only as posting locks (ADR-0007/0009). Finance users need statements for a month, quarter, or arbitrary range, and month-over-month comparison. A latent defect also surfaced: `closeFiscalPeriod()` swept *all* revenue/expense into Retained Earnings, including activity dated after the period end.

## Decision

1. **Statement windows (`packages/kernel/src/reports.ts`):** `StatementPeriodOptions { periodId?, from?, to? }` and `StatementPeriod { periodId, label, from, to }`. `getFinancialStatements`, `getCashFlowStatement`, and `getTrialBalance` accept the options additively; `FinancialStatements.period` is always present (`"All time"` when unscoped).
   - Income Statement and Cash Flow cover entries with `posting_date` in `[from, to]`; Balance Sheet and Trial Balance are cumulative as of `to`.
   - For scoped windows the Income Statement excludes `kernel:fiscal_periods / period_close` entries so a closed month still reports its own P&L; the all-time view is unchanged.
   - `CashFlowStatement.beginningCashCents` (cash before `from`) is added; reconciliation is `beginning + net change = cash as of to`.
   - Date-only `to` means end of that UTC day; `periodId` together with `from`/`to`, malformed dates, or `from > to` are 400s; unknown periods are 404.
2. **Comparison:** `getComparativeFinancialStatements(db, periods[])` and `GET /api/ledger/statements/compare?periodIds=a,b` (max 12, request order) computed from one ledger read.
3. **HTTP:** `/api/ledger/statements`, `/api/ledger/cash-flow`, and `/api/ledger/trial-balance` accept `?periodId=` or `?from=&to=`; all documented in OpenAPI 3.1.
4. **Close fix (`packages/kernel/src/ledger.ts`):** `closeFiscalPeriod()` now closes the trial balance as of the period's `endDate`, so later-dated activity keeps its P&L.
5. **Web:** `PeriodSelector` on Financial Statements (with "Compare with" and a Δ column) and Trial Balance; the dev shell runs on non-overlapping monthly fiscal periods (Jan 2026 → current month + 3) instead of the single `fy_default` period.

## Consequences

- Month-end packages, MoM comparisons, and as-of balance sheets come straight from the immutable ledger, with the equation and cash reconciliation holding in every window.
- Posting-date period lookup assumes non-overlapping periods; hosts must not mix a catch-all period with monthly periods.

## Verification

- `packages/kernel/src/kernel.invariants.test.ts`: per-period P&L isolation, cumulative balance sheet, cash roll-forward, close before/after later activity (temporary accounts zero as of period end, later P&L intact), comparison, HTTP 400/404, unchanged defaults.
- `apps/api/src/openapi.test.ts`, `apps/web/src/server/kernel-workflow.test.ts` (monthly dev-shell periods), and a browser dry run at desktop and phone widths.

## Revision History

- `1.0.0` (2026-12-19): Initial accepted specification for Phase 7.
