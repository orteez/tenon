# ADR-0013: Trial Balance, Account Ledger Drill-Down, Debt-Financing Classification & Chart-of-Accounts Governance

- **Version:** 1.0.0
- **Status:** Accepted
- **Date:** 2026-12-19
- **Scope:** `@tenon/kernel`, `@tenon/sim-harness`, `@tenon/api`, `@tenon/web`, `@tenon/cli`
- **Supersedes:** None

## Context

After ADR-0011 the kernel produced a reconciled three-statement package, but finance reviewers still lacked the two artifacts an auditor asks for first:

1. **A first-class Trial Balance.** `getTrialBalance()` lived in `ledger.ts` as an internal helper returning loosely named `accounts[]` rows that included zero-activity accounts and carried no generation timestamp.
2. **Per-account ledger drill-down.** There was no way to go from a Trial Balance line to the journal entries that produced it, with a running balance and reversal markers.

Two further gaps appeared as the module suite grew:

3. **Debt financing was misclassified.** The direct-method cash-flow classifier (ADR-0011) mapped only equity counter-accounts to *financing*. Borrowing and repaying principal on long-term debt (`24xx`) would have landed in *operating*, violating GAAP ASC 230.
4. **No cross-module Chart-of-Accounts check.** ADR-0005 mandates a shared CoA, but nothing stopped a new module from redeclaring `1000` with a different name, type, or normal balance.

## Decision

1. **Trial Balance & Account Ledger (`packages/kernel/src/reports.ts`, re-exported from `index.ts`):**
   - `TrialBalanceLine { accountCode, accountName, accountType, debitCents, creditCents, balanceCents }` — `balanceCents` is signed by the account's declared `normalBalance` (so contra-assets such as `1510 Accumulated Depreciation` show a positive balance).
   - `TrialBalance { lines, totalDebitCents, totalCreditCents, isBalanced, generatedAt, accounts }` — `lines` contains only accounts with postings, sorted by code. `accounts` keeps the previous per-account row shape (including zero-activity accounts) and is **deprecated**; it is retained for backwards compatibility with existing module tests, the scaffold template, and period close, and will be removed in a future MAJOR revision.
   - `AccountLedgerEntry { journalEntryId, postedAt, memo, moduleId, recordId, debitCents, creditCents, runningBalanceCents, reversedEntryId }` and `AccountLedger { accountCode, accountName, accountType, entries, endingBalanceCents }`. Entries are chronological (`postedAt`, then `journalEntryId` for determinism); multiple lines of one entry on the same account are summed into one row.
   - `getTrialBalance(db)` and `getAccountLedger(db, accountCode)` (throws `AccountNotFoundError` → HTTP 404 `ACCOUNT_NOT_FOUND`). `getFinancialStatements()` additively embeds `trialBalance`.
2. **HTTP (`packages/kernel/src/http.ts`):** `GET /api/ledger/trial-balance` now returns the new shape; new `GET /api/ledger/accounts/:accountCode/entries`. Both are described in the dynamic OpenAPI 3.1 spec (`TrialBalance`, `TrialBalanceLine`, `AccountLedger`, `AccountLedgerEntry`, `AccountCodePath`).
3. **Cash-flow classifier precedence:** equity → *financing*; `24xx` (long-term debt / notes payable) → *financing*; `15xx` → *investing*; otherwise *operating*. Classification is per journal entry, so modules SHOULD post interest (`65xx`) as a separate entry from principal repayment to keep interest in operating activities. A seller-financed asset purchase (`1500` ↔ `2400`) involves no cash and does not appear.
4. **Harness invariant #10 (`assertKernelInvariants()`):** the Trial Balance must be balanced; totals and every line must equal the raw journal-line sums; lines must cover exactly the accounts with postings; per-type totals must agree with the Balance Sheet and Income Statement. Computed in memory from data the harness already loads.
5. **Web (`apps/web/src/reports/TrialBalanceView.tsx`):** a Trial Balance tab grouped by account type with a balanced badge, summary tiles, and an accessible drill-down panel showing the account ledger with running balance and REVERSAL markers; refreshes with the rest of the shell after transitions.
6. **CLI Chart-of-Accounts governance (`packages/cli/src/chart-of-accounts.ts`):** `buildConsolidatedChartOfAccounts()` and `findChartOfAccountsConflicts()` detect `name`, `type`, `normalBalance`, and code-`range` conflicts (`1xxx` asset, `2xxx` liability, `3xxx` equity, `4xxx` revenue, `5xxx`–`9xxx` expense). `tenon coa [paths…] [--json]` prints the consolidated chart and exits non-zero on conflict. `DEFAULT_MODULE_MANIFESTS` (`packages/cli/src/default-manifests.ts`) is the single registry list; a CLI test asserts it is conflict-free so CI fails on any inconsistent redeclaration.

## Consequences

- Auditors and operators get a Trial Balance → account → journal entry drill path over HTTP, OpenAPI, and the Web UI.
- Debt financing appears correctly in the Statement of Cash Flows; the 11-module seed now reports `$350,000` net financing (`$100,000` equity + `$250,000` net notes payable principal).
- Every future module is mechanically checked against the shared Chart of Accounts.
- `TrialBalance.accounts` is now technical debt with a documented removal path.

## Verification

- `packages/kernel/src/kernel.invariants.test.ts`: trial balance totals and normal-balance signs, reversal netting, ledger running balances and deterministic ordering, HTTP routes including 404, and `24xx` financing classification via an ad-hoc manifest.
- `apps/api/src/openapi.test.ts`: new paths, parameter, and component schemas.
- `packages/cli/src/chart-of-accounts.test.ts`: zero conflicts across built-in modules; synthetic name/type/range/normal-balance conflicts; `tenon coa` text/JSON output and exit codes.
- `apps/web/src/server/kernel-workflow.test.ts`: full 11-module seeded workflow with invariant #10 active.

## Revision History

- `1.0.0` (2026-12-19): Initial accepted specification for Phase 6.
