# ADR-0011: Three-Statement Direct-Method Cash Flow & Ledger Reconciliation

- **Version:** 1.0.0
- **Status:** Accepted
- **Date:** 2026-12-18
- **Scope:** `@tenon/kernel`, `@tenon/sim-harness`, `@tenon/web`
- **Supersedes:** None

## Context

ADR-0007 delivered live GAAP-aligned Income Statement (P&L) and Balance Sheet reporting (`getFinancialStatements`) derived directly from the immutable double-entry General Ledger, and ADR-0009 added immutable reversing journal entries (`reverseJournalEntry`) and permanent fiscal period-end closing entries (`closeFiscalPeriod`).

However, two gaps remained between a two-statement prototype and a complete three-statement audit-grade ERP:

1. **Missing Statement of Cash Flows:** Operators and finance reviewers could inspect profitability (Income Statement) and financial position (Balance Sheet), as well as net cash balance (`1000`), without seeing *why* cash changed across Operating, Investing, and Financing activities. Under GAAP/IFRS, complete financial reporting requires a Statement of Cash Flows that reconciles period cash movements directly to the Balance Sheet Cash balance.
2. **Irreversible Period Close Guardrail in the Web Shell:** ADR-0009 added `POST /api/periods/:periodId/close`, which permanently transfers temporary P&L balances into `3100 Retained Earnings` and seals the fiscal period against reopening. The Web UI previously exposed only the reversible lock/unlock toggle (`#period-lock-toggle`) and lacked an explicit confirmation workflow for permanent period close alongside the third financial statement.

Per ADR-0001 governance, cash-flow derivation and reconciliation belong in the immutable `@tenon/kernel`, must be continuously asserted by `@tenon/sim-harness`, and must remain 100% backwards-compatible with existing vertical modules and callers.

## Decision

Extend `@tenon/kernel`, `@tenon/sim-harness`, and `@tenon/web` additively with a Direct-Method Statement of Cash Flows, continuous cash reconciliation invariants, and a Web UI Period Close confirmation workflow:

1. **Direct-Method Cash Flow Engine (`packages/kernel/src/reports.ts`, re-exported by `packages/kernel/src/index.ts`):**
   - Adds and exports strictly typed contracts:
     - `CashFlowCategory = "operating" | "investing" | "financing"`
     - `CashFlowLineItem` (recording `entryId`, entry memo/description, `counterAccountCode`, `counterAccountName`, `category`, signed `amountCents`, and source metadata such as module/record identifiers)
     - `CashFlowStatement`:
       - `cashAccountCode: string`
       - `operatingActivities: CashFlowLineItem[]`
       - `investingActivities: CashFlowLineItem[]`
       - `financingActivities: CashFlowLineItem[]`
       - `netOperatingCents: number`
       - `netInvestingCents: number`
       - `netFinancingCents: number`
       - `netCashChangeCents: number`
       - `endingCashCents: number`
       - `balanceSheetCashCents: number`
       - `reconcilesWithBalanceSheet: boolean`
   - Implements `getCashFlowStatement(db, cashAccountCode = "1000"): Promise<CashFlowStatement>`:
     - Scans all `journal_entries` and `journal_lines` touching `cashAccountCode` and computes the net cash delta per journal entry (`debitCents - creditCents` on `cashAccountCode`).
     - **Zero-Net Exclusion:** Skips cash-to-cash internal entries whose net delta on `cashAccountCode` is `0` so transfers between cash legs never distort activity totals.
     - **Deterministic Activity Classification:** Inspects the counter-account(s) (`code !== cashAccountCode`) within the same journal entry in strict precedence order:
       1. If any counter-account has `account.type === "equity"` → `"financing"` (e.g., `3000 Common Stock & Paid-In Capital` contributions).
       2. Else if any counter-account has `account.code.startsWith("15")` → `"investing"` (e.g., `1500 Property, Plant & Equipment` capitalizations and fixed-asset disposals).
       3. Else → `"operating"` (e.g., AR collections, AP payments, deferred revenue upfront cash collection, payroll, and expense reimbursements).
     - **Reversal Handling:** Immutable reversing entries posted via `reverseJournalEntry()` flip `"debit"` ↔ `"credit"` while preserving identical counter-account codes. Consequently, reversing a cash-touching entry automatically generates an opposite-signed cash flow line in the exact same category (`operating`, `investing`, or `financing`), netting cleanly to zero while preserving full audit visibility.
     - **Rollups & Reconciliation:** Sums each activity bucket (`netOperatingCents`, `netInvestingCents`, `netFinancingCents`), computes `netCashChangeCents = netOperatingCents + netInvestingCents + netFinancingCents` and `endingCashCents = netCashChangeCents`, loads `balanceSheetCashCents` from the Trial Balance / Balance Sheet for `cashAccountCode` (`0` when no postings exist), and sets `reconcilesWithBalanceSheet = endingCashCents === balanceSheetCashCents`.
   - Embeds `cashFlowStatement` into the object returned by `getFinancialStatements(db)` and updates the `FinancialStatements` interface so three-statement consumers receive Income Statement, Balance Sheet, and Statement of Cash Flows in a single consistent snapshot.
2. **HTTP Endpoint (`packages/kernel/src/http.ts`):**
   - Adds `GET /api/ledger/cash-flow` returning `getCashFlowStatement(options.db, cashAccountCode)` with an optional `?account=` query parameter defaulting to `"1000"`.
   - `GET /api/ledger/statements` now includes `cashFlowStatement` automatically alongside `incomeStatement` and `balanceSheet`.
3. **Continuous Reconciliation Invariant (`packages/sim-harness/src/invariants.ts`):**
   - Extends `assertKernelInvariants()` to invoke `getCashFlowStatement(db)` and assert `reconcilesWithBalanceSheet === true` (i.e., `endingCashCents === balanceSheetCashCents`), throwing `InvariantViolationError` with exact mismatch amounts if the Cash Flow Statement ever diverges from the Balance Sheet cash account.
4. **Web UI Three-Statement View & Period Close Confirmation (`apps/web`):**
   - **Direct-Method Statement of Cash Flows Card (`apps/web/src/reports/FinancialStatementsView.tsx`):**
     - Exports `CashFlowCategory`, `CashFlowLineItemDto`, and `CashFlowStatementDto`, and accepts optional `cashFlowStatement?: CashFlowStatementDto` on the `FinancialStatements` DTO so existing callers remain backwards-compatible.
     - Renders a **Statement of Cash Flows (Direct Method)** card alongside the Income Statement and Balance Sheet when `cashFlowStatement` is present, displaying a reconciliation status badge (`Reconciles with Cash` in emerald vs. `Out of Balance` alert when false), three categorized sections (**Operating Activities**, **Investing Activities**, **Financing Activities**) with tabular signed currency lines and section subtotals, graceful empty states (`"No cash activity in this category"`), and a summary footer comparing Net Change in Cash, Ending Cash (Statement of Cash Flows), and Cash per Balance Sheet (`1000`).
   - **Period Close Confirmation UI:** Pairs the existing reversible period lock toggle with an explicit confirmation step before invoking `POST /api/periods/:periodId/close`, ensuring operators acknowledge the permanent transfer of temporary P&L balances into `3100 Retained Earnings` and the irreversible sealing of the fiscal period (`status: "closed"`).

## Consequences

- `tenon` now produces a complete GAAP-aligned three-statement financial package (Income Statement, Balance Sheet, and Direct-Method Statement of Cash Flows) from a single immutable General Ledger source of truth.
- Every vertical module—current and future—automatically populates the correct Cash Flow section strictly from its declared Chart of Accounts codes and types, requiring zero module-specific reporting logic.
- Cash-to-cash neutral entries are excluded without hiding legitimate offsetting reversals, and continuous verification in `assertKernelInvariants()` guarantees `endingCashCents === balanceSheetCashCents` on every fuzz step and integration test.
- Multi-period beginning/ending cash roll-forwards (scoping `getCashFlowStatement` by `period_id` or date range once comparative periods are added) remain a clean additive enhancement for a future ADR.
- The classification rule uses account-type and prefix conventions (`equity` and `15xx`); future non-operating cash items outside `15xx`/`3xxx` (such as debt financing `25xx` loans) can be explicitly mapped via a future minor revision to this ADR.

## Verification

- Kernel invariant and HTTP integration suite (`packages/kernel/src/kernel.invariants.test.ts`):
  - Empty-ledger cash flow reconciliation (`endingCashCents === 0 === balanceSheetCashCents`).
  - Accurate classification across Operating, Investing (`1500`/`1510`), and Financing (`3000`) entries.
  - Reversal handling confirming opposite-signed mirror lines net cleanly to zero while maintaining `reconcilesWithBalanceSheet === true`.
  - `GET /api/ledger/cash-flow` response contract and optional `?account=` query parameter handling.
- Continuous invariant verification via `assertKernelInvariants()` (including `endingCashCents === balanceSheetCashCents`) across all vertical module fuzz suites under `bun run test:invariants`.
- Formatting, static analysis, type safety, and production build checks via `bun run lint`, `bun run typecheck`, and `bun run build:web`.

## Revision History

- `1.0.0` (2026-12-18): Initial accepted specification for Phase 5 Direct-Method Cash Flow Statement, continuous cash reconciliation invariant, `GET /api/ledger/cash-flow`, Web UI three-statement card, and permanent Period Close confirmation UX.
