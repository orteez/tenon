import type { AccountType } from "@tenon/manifest-sdk";
import { asc, eq } from "drizzle-orm";
import type { KernelExecutor } from "./db.js";
import { AccountNotFoundError, RecordNotFoundError, ValidationError } from "./errors.js";
import {
  type AccountRow,
  type JournalEntryRow,
  type JournalLineRow,
  accounts,
  fiscalPeriods,
  journalEntries,
  journalLines,
} from "./schema.js";

/**
 * Optional reporting window for statements. Supply either `periodId` (resolves `from`/`to`
 * from the fiscal period's start/end dates) or an explicit `from`/`to` range.
 */
export interface StatementPeriodOptions {
  /** Fiscal period id; resolves from/to from the period's start/end dates. */
  periodId?: string;
  /** ISO date or datetime, inclusive. */
  from?: string;
  /** ISO date or datetime, inclusive (date-only means end of that day UTC). */
  to?: string;
}

/** The resolved reporting window a statement was computed for. */
export interface StatementPeriod {
  periodId: string | null;
  /** Period name, or "All time", or "YYYY-MM-DD – YYYY-MM-DD". */
  label: string;
  /** ISO timestamp (inclusive lower bound), or null when unbounded. */
  from: string | null;
  /** ISO timestamp (inclusive upper bound), or null when unbounded. */
  to: string | null;
}

/** Maximum number of periods accepted by `getComparativeFinancialStatements`. */
export const MAX_COMPARATIVE_PERIODS = 12;

interface ResolvedStatementPeriod {
  period: StatementPeriod;
  fromDate: Date | null;
  toDate: Date | null;
}

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

function parseBoundary(raw: string, field: "from" | "to"): Date {
  const value = raw.trim();
  let parsed: Date | null = null;
  if (DATE_ONLY_PATTERN.test(value)) {
    parsed = new Date(field === "from" ? `${value}T00:00:00.000Z` : `${value}T23:59:59.999Z`);
    // Reject impossible calendar dates such as 2026-02-31 (Date rolls them over).
    if (!Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) !== value) {
      parsed = null;
    }
  } else if (DATETIME_PATTERN.test(value)) {
    parsed = new Date(value);
  }
  if (!parsed || Number.isNaN(parsed.getTime())) {
    throw new ValidationError(
      `Invalid "${field}" date "${raw}": expected an ISO date (YYYY-MM-DD) or datetime`,
      { field, value: raw },
    );
  }
  return parsed;
}

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Resolves `StatementPeriodOptions` into concrete inclusive bounds. Throws
 * `RecordNotFoundError` (404) for an unknown `periodId` and `ValidationError` (400) for
 * malformed dates, `from` after `to`, or `periodId` combined with `from`/`to`.
 */
async function resolveStatementPeriod(
  db: KernelExecutor,
  options?: StatementPeriodOptions,
): Promise<ResolvedStatementPeriod> {
  const periodId = options?.periodId?.trim() || undefined;
  const rawFrom = options?.from?.trim() || undefined;
  const rawTo = options?.to?.trim() || undefined;

  if (periodId) {
    if (rawFrom || rawTo) {
      throw new ValidationError('Specify either "periodId" or "from"/"to", not both', {
        periodId,
        from: rawFrom ?? null,
        to: rawTo ?? null,
      });
    }
    const rows = await db
      .select()
      .from(fiscalPeriods)
      .where(eq(fiscalPeriods.id, periodId))
      .limit(1);
    const fiscal = rows[0];
    if (!fiscal) {
      throw new RecordNotFoundError(`Fiscal period "${periodId}" not found`, { periodId });
    }
    return {
      period: {
        periodId: fiscal.id,
        label: fiscal.name,
        from: fiscal.startDate.toISOString(),
        to: fiscal.endDate.toISOString(),
      },
      fromDate: fiscal.startDate,
      toDate: fiscal.endDate,
    };
  }

  if (!rawFrom && !rawTo) {
    return {
      period: { periodId: null, label: "All time", from: null, to: null },
      fromDate: null,
      toDate: null,
    };
  }

  const fromDate = rawFrom ? parseBoundary(rawFrom, "from") : null;
  const toDate = rawTo ? parseBoundary(rawTo, "to") : null;
  if (fromDate && toDate && fromDate.getTime() > toDate.getTime()) {
    throw new ValidationError(`"from" (${rawFrom}) must be on or before "to" (${rawTo})`, {
      from: rawFrom,
      to: rawTo,
    });
  }

  let label: string;
  if (fromDate && toDate) {
    label = `${isoDay(fromDate)} – ${isoDay(toDate)}`;
  } else if (fromDate) {
    label = `From ${isoDay(fromDate)}`;
  } else {
    label = `Through ${isoDay(toDate as Date)}`;
  }

  return {
    period: {
      periodId: null,
      label,
      from: fromDate ? fromDate.toISOString() : null,
      to: toDate ? toDate.toISOString() : null,
    },
    fromDate,
    toDate,
  };
}

function isClosingEntry(entry: Pick<JournalEntryRow, "moduleId" | "transitionId">): boolean {
  return entry.moduleId === "kernel:fiscal_periods" && entry.transitionId === "period_close";
}

interface LedgerSnapshot {
  accounts: AccountRow[];
  /** Ordered by postingDate asc, then createdAt asc. */
  entries: JournalEntryRow[];
  lines: JournalLineRow[];
}

async function loadLedgerSnapshot(db: KernelExecutor): Promise<LedgerSnapshot> {
  const [allAccounts, allEntries, allLines] = await Promise.all([
    db.select().from(accounts),
    db
      .select()
      .from(journalEntries)
      .orderBy(asc(journalEntries.postingDate), asc(journalEntries.createdAt)),
    db.select().from(journalLines),
  ]);
  return { accounts: allAccounts, entries: allEntries, lines: allLines };
}

/** Returns the journal lines whose parent entry satisfies `predicate`. */
function filterLines(
  snapshot: LedgerSnapshot,
  predicate: (entry: JournalEntryRow) => boolean,
): JournalLineRow[] {
  const included = new Set<string>();
  for (const entry of snapshot.entries) {
    if (predicate(entry)) included.add(entry.id);
  }
  return snapshot.lines.filter((line) => included.has(line.journalEntryId));
}

function onOrBefore(entry: JournalEntryRow, bound: Date | null): boolean {
  return bound === null || entry.postingDate.getTime() <= bound.getTime();
}

function onOrAfter(entry: JournalEntryRow, bound: Date | null): boolean {
  return bound === null || entry.postingDate.getTime() >= bound.getTime();
}

/**
 * Legacy per-account trial balance row (every account in the Chart of Accounts, including
 * zero-activity accounts). Retained on `TrialBalance.accounts` for backward compatibility.
 */
export interface TrialBalanceAccount {
  code: string;
  name: string;
  type: string;
  normalBalance: string;
  debitCents: number;
  creditCents: number;
  netBalanceCents: number;
}

export interface TrialBalanceLine {
  accountCode: string;
  accountName: string;
  accountType: AccountType;
  /** Sum of all debit postings to the account. */
  debitCents: number;
  /** Sum of all credit postings to the account. */
  creditCents: number;
  /**
   * Normal-balance signed: debit-normal accounts = debits - credits;
   * credit-normal accounts = credits - debits.
   */
  balanceCents: number;
  /** The account's declared normal balance side. */
  normalBalance: "debit" | "credit";
  /**
   * True when the normal balance is opposite to the account type's natural side
   * (e.g. `1510 Accumulated Depreciation`: an asset with a credit normal balance).
   * A contra account's positive `balanceCents` reduces its type's total.
   */
  isContra: boolean;
}

/** Debit for assets and expenses; credit for liabilities, equity, and revenue. */
export function naturalNormalBalance(type: AccountType): "debit" | "credit" {
  return type === "asset" || type === "expense" ? "debit" : "credit";
}

export interface TrialBalance {
  /** Sorted by accountCode asc; only accounts with any postings. */
  lines: TrialBalanceLine[];
  totalDebitCents: number;
  totalCreditCents: number;
  /** totalDebitCents === totalCreditCents */
  isBalanced: boolean;
  /** ISO timestamp. */
  generatedAt: string;
  /**
   * @deprecated Legacy view listing every Chart of Accounts entry (including zero-activity
   * accounts). Prefer `lines`.
   */
  accounts: TrialBalanceAccount[];
}

export interface AccountLedgerEntry {
  journalEntryId: string;
  /** ISO posting date. */
  postedAt: string;
  /** Journal entry description. */
  memo: string | null;
  moduleId: string | null;
  recordId: string | null;
  debitCents: number;
  creditCents: number;
  /** Normal-balance signed running balance, chronological order. */
  runningBalanceCents: number;
  reversedEntryId: string | null;
}

export interface AccountLedger {
  accountCode: string;
  accountName: string;
  accountType: TrialBalanceLine["accountType"];
  /** Chronological asc (postedAt, then journalEntryId). */
  entries: AccountLedgerEntry[];
  endingBalanceCents: number;
}

function normalSignedBalance(
  normalBalance: string,
  debitCents: number,
  creditCents: number,
): number {
  return normalBalance === "credit" ? creditCents - debitCents : debitCents - creditCents;
}

/**
 * Computes the General Ledger Trial Balance: per-account debit/credit totals with
 * normal-balance signed balances, global totals, and the double-entry balance check.
 * With `options`, the trial balance is cumulative as of the window's `to` bound
 * (all entries with posting date <= `to`); `from` does not narrow it.
 */
export async function getTrialBalance(
  db: KernelExecutor,
  options?: StatementPeriodOptions,
): Promise<TrialBalance> {
  const hasWindow = Boolean(
    options?.periodId?.trim() || options?.from?.trim() || options?.to?.trim(),
  );
  if (!hasWindow) {
    const [allAccounts, allLines] = await Promise.all([
      db.select().from(accounts),
      db.select().from(journalLines),
    ]);
    return buildTrialBalance(allAccounts, allLines);
  }
  const resolved = await resolveStatementPeriod(db, options);
  const snapshot = await loadLedgerSnapshot(db);
  return buildTrialBalance(
    snapshot.accounts,
    filterLines(snapshot, (entry) => onOrBefore(entry, resolved.toDate)),
  );
}

function buildTrialBalance(allAccounts: AccountRow[], allLines: JournalLineRow[]): TrialBalance {
  const totalsByCode = new Map<string, { debitCents: number; creditCents: number }>();
  for (const acct of allAccounts) {
    totalsByCode.set(acct.code, { debitCents: 0, creditCents: 0 });
  }

  const postedCodes = new Set<string>();
  let totalDebitCents = 0;
  let totalCreditCents = 0;

  for (const line of allLines) {
    postedCodes.add(line.accountCode);
    const current = totalsByCode.get(line.accountCode) ?? { debitCents: 0, creditCents: 0 };
    if (line.side === "debit") {
      current.debitCents += line.amountCents;
      totalDebitCents += line.amountCents;
    } else {
      current.creditCents += line.amountCents;
      totalCreditCents += line.amountCents;
    }
    totalsByCode.set(line.accountCode, current);
  }

  const sortedAccounts = [...allAccounts].sort((a, b) =>
    a.code < b.code ? -1 : a.code > b.code ? 1 : 0,
  );

  const legacyAccounts: TrialBalanceAccount[] = [];
  const lines: TrialBalanceLine[] = [];
  for (const acct of sortedAccounts) {
    const totals = totalsByCode.get(acct.code) ?? { debitCents: 0, creditCents: 0 };
    const balanceCents = normalSignedBalance(
      acct.normalBalance,
      totals.debitCents,
      totals.creditCents,
    );
    legacyAccounts.push({
      code: acct.code,
      name: acct.name,
      type: acct.type,
      normalBalance: acct.normalBalance,
      debitCents: totals.debitCents,
      creditCents: totals.creditCents,
      netBalanceCents: balanceCents,
    });
    if (postedCodes.has(acct.code)) {
      lines.push({
        accountCode: acct.code,
        accountName: acct.name,
        accountType: acct.type as AccountType,
        debitCents: totals.debitCents,
        creditCents: totals.creditCents,
        balanceCents,
        normalBalance: acct.normalBalance === "credit" ? "credit" : "debit",
        isContra: acct.normalBalance !== naturalNormalBalance(acct.type as AccountType),
      });
    }
  }

  return {
    lines,
    totalDebitCents,
    totalCreditCents,
    isBalanced: totalDebitCents === totalCreditCents,
    generatedAt: new Date().toISOString(),
    accounts: legacyAccounts,
  };
}

/**
 * Returns the chronological General Ledger detail for a single account: one row per journal
 * entry touching the account (multiple lines of one entry on the same account are summed),
 * with a normal-balance signed running balance. Throws `AccountNotFoundError` for unknown codes.
 */
export async function getAccountLedger(
  db: KernelExecutor,
  accountCode: string,
): Promise<AccountLedger> {
  const accountRows = await db
    .select()
    .from(accounts)
    .where(eq(accounts.code, accountCode))
    .limit(1);
  const account = accountRows[0];
  if (!account) {
    throw new AccountNotFoundError(`Account "${accountCode}" not found`, { accountCode });
  }

  const rows = await db
    .select({
      journalEntryId: journalLines.journalEntryId,
      side: journalLines.side,
      amountCents: journalLines.amountCents,
      postingDate: journalEntries.postingDate,
      description: journalEntries.description,
      moduleId: journalEntries.moduleId,
      recordId: journalEntries.recordId,
      reversedEntryId: journalEntries.reversedEntryId,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.journalEntryId, journalEntries.id))
    .where(eq(journalLines.accountCode, accountCode));

  const byEntry = new Map<
    string,
    Omit<AccountLedgerEntry, "postedAt" | "runningBalanceCents"> & { postingDate: Date }
  >();
  for (const row of rows) {
    let agg = byEntry.get(row.journalEntryId);
    if (!agg) {
      agg = {
        journalEntryId: row.journalEntryId,
        postingDate: row.postingDate,
        memo: row.description ?? null,
        moduleId: row.moduleId ?? null,
        recordId: row.recordId ?? null,
        debitCents: 0,
        creditCents: 0,
        reversedEntryId: row.reversedEntryId ?? null,
      };
      byEntry.set(row.journalEntryId, agg);
    }
    if (row.side === "debit") {
      agg.debitCents += row.amountCents;
    } else {
      agg.creditCents += row.amountCents;
    }
  }

  const ordered = [...byEntry.values()].sort((a, b) => {
    const dt = a.postingDate.getTime() - b.postingDate.getTime();
    if (dt !== 0) return dt;
    return a.journalEntryId < b.journalEntryId ? -1 : a.journalEntryId > b.journalEntryId ? 1 : 0;
  });

  let running = 0;
  const entries: AccountLedgerEntry[] = ordered.map(({ postingDate, ...rest }) => {
    running += normalSignedBalance(account.normalBalance, rest.debitCents, rest.creditCents);
    return {
      journalEntryId: rest.journalEntryId,
      postedAt: postingDate.toISOString(),
      memo: rest.memo,
      moduleId: rest.moduleId,
      recordId: rest.recordId,
      debitCents: rest.debitCents,
      creditCents: rest.creditCents,
      runningBalanceCents: running,
      reversedEntryId: rest.reversedEntryId,
    };
  });

  return {
    accountCode: account.code,
    accountName: account.name,
    accountType: account.type as AccountType,
    entries,
    endingBalanceCents: running,
  };
}

export type CashFlowCategory = "operating" | "investing" | "financing";

export interface CashFlowLineItem {
  entryId: string;
  postingDate: string;
  moduleId: string;
  recordId: string;
  transitionId: string;
  description: string;
  counterAccountCode: string;
  counterAccountName: string;
  category: CashFlowCategory;
  amountCents: number;
}

export interface CashFlowStatement {
  cashAccountCode: string;
  operatingActivities: CashFlowLineItem[];
  investingActivities: CashFlowLineItem[];
  financingActivities: CashFlowLineItem[];
  netOperatingCents: number;
  netInvestingCents: number;
  netFinancingCents: number;
  netCashChangeCents: number;
  /**
   * Cash balance from entries posted before the window's `from` bound
   * (0 for all-time or open-start windows).
   */
  beginningCashCents: number;
  /** beginningCashCents + netCashChangeCents. */
  endingCashCents: number;
  /** Balance Sheet cash as of the window's `to` bound (all-time when unbounded). */
  balanceSheetCashCents: number;
  /** endingCashCents === balanceSheetCashCents */
  reconcilesWithBalanceSheet: boolean;
}

export interface StatementAccountLine {
  code: string;
  name: string;
  type: string;
  normalBalance: string;
  debitCents: number;
  creditCents: number;
  balanceCents: number;
}

export interface IncomeStatement {
  revenueAccounts: StatementAccountLine[];
  expenseAccounts: StatementAccountLine[];
  totalRevenueCents: number;
  totalExpenseCents: number;
  netIncomeCents: number;
}

export interface BalanceSheet {
  assetAccounts: StatementAccountLine[];
  liabilityAccounts: StatementAccountLine[];
  equityAccounts: StatementAccountLine[];
  totalAssetsCents: number;
  totalLiabilitiesCents: number;
  totalEquityCents: number;
  retainedEarningsCents: number;
  totalLiabilitiesAndEquityCents: number;
  equationHolds: boolean;
}

export interface FinancialStatements {
  /** Balance sheet date: the window's `to` bound, or the generation time when unbounded. */
  asOf: string;
  /** The reporting window these statements cover. */
  period: StatementPeriod;
  incomeStatement: IncomeStatement;
  balanceSheet: BalanceSheet;
  cashFlowStatement: CashFlowStatement;
  trialBalance: TrialBalance;
}

function toStatementLine(
  account: TrialBalanceAccount,
  naturalSide: "debit" | "credit",
): StatementAccountLine {
  const balanceCents =
    naturalSide === "debit"
      ? account.debitCents - account.creditCents
      : account.creditCents - account.debitCents;

  return {
    code: account.code,
    name: account.name,
    type: account.type,
    normalBalance: account.normalBalance,
    debitCents: account.debitCents,
    creditCents: account.creditCents,
    balanceCents,
  };
}

function cashDelta(lines: readonly JournalLineRow[], cashAccountCode: string): number {
  let delta = 0;
  for (const line of lines) {
    if (line.accountCode === cashAccountCode) {
      delta += line.side === "debit" ? line.amountCents : -line.amountCents;
    }
  }
  return delta;
}

function buildCashFlowStatement(
  snapshot: LedgerSnapshot,
  cashAccountCode: string,
  window: Pick<ResolvedStatementPeriod, "fromDate" | "toDate">,
): CashFlowStatement {
  const { fromDate, toDate } = window;
  const accountMap = new Map<string, AccountRow>(snapshot.accounts.map((a) => [a.code, a]));
  const linesByEntry = new Map<string, JournalLineRow[]>();
  for (const line of snapshot.lines) {
    const bucket = linesByEntry.get(line.journalEntryId) ?? [];
    bucket.push(line);
    linesByEntry.set(line.journalEntryId, bucket);
  }

  const operatingActivities: CashFlowLineItem[] = [];
  const investingActivities: CashFlowLineItem[] = [];
  const financingActivities: CashFlowLineItem[] = [];
  let beginningCashCents = 0;
  let balanceSheetCashCents = 0;

  for (const entry of snapshot.entries) {
    const entryLines = linesByEntry.get(entry.id) ?? [];
    const cashDeltaCents = cashDelta(entryLines, cashAccountCode);

    if (!onOrBefore(entry, toDate)) {
      continue;
    }
    balanceSheetCashCents += cashDeltaCents;
    if (!onOrAfter(entry, fromDate)) {
      beginningCashCents += cashDeltaCents;
      continue;
    }

    if (cashDeltaCents === 0) {
      continue;
    }

    const counterCodes: string[] = [];
    const seenCounterCodes = new Set<string>();
    for (const line of entryLines) {
      if (line.accountCode !== cashAccountCode && !seenCounterCodes.has(line.accountCode)) {
        seenCounterCodes.add(line.accountCode);
        counterCodes.push(line.accountCode);
      }
    }

    const counterAccounts: AccountRow[] = [];
    for (const code of counterCodes) {
      const acct = accountMap.get(code);
      if (acct) {
        counterAccounts.push(acct);
      }
    }

    const equityAccount = counterAccounts.find((a) => a.type === "equity");
    const longTermDebtAccount = counterAccounts.find((a) => a.code.startsWith("24"));
    const investingAccount = counterAccounts.find((a) => a.code.startsWith("15"));

    let category: CashFlowCategory = "operating";
    let primaryAccount: AccountRow | undefined = counterAccounts[0];
    if (equityAccount) {
      category = "financing";
      primaryAccount = equityAccount;
    } else if (longTermDebtAccount) {
      category = "financing";
      primaryAccount = longTermDebtAccount;
    } else if (investingAccount) {
      category = "investing";
      primaryAccount = investingAccount;
    }

    const fallbackCode = counterCodes[0] ?? cashAccountCode;
    const item: CashFlowLineItem = {
      entryId: entry.id,
      postingDate: entry.postingDate.toISOString(),
      moduleId: entry.moduleId,
      recordId: entry.recordId,
      transitionId: entry.transitionId,
      description: entry.description,
      counterAccountCode: primaryAccount?.code ?? fallbackCode,
      counterAccountName: primaryAccount?.name ?? fallbackCode,
      category,
      amountCents: cashDeltaCents,
    };

    switch (category) {
      case "financing":
        financingActivities.push(item);
        break;
      case "investing":
        investingActivities.push(item);
        break;
      case "operating":
        operatingActivities.push(item);
        break;
    }
  }

  const netOperatingCents = operatingActivities.reduce((sum, item) => sum + item.amountCents, 0);
  const netInvestingCents = investingActivities.reduce((sum, item) => sum + item.amountCents, 0);
  const netFinancingCents = financingActivities.reduce((sum, item) => sum + item.amountCents, 0);
  const netCashChangeCents = netOperatingCents + netInvestingCents + netFinancingCents;
  const endingCashCents = beginningCashCents + netCashChangeCents;

  return {
    cashAccountCode,
    operatingActivities,
    investingActivities,
    financingActivities,
    netOperatingCents,
    netInvestingCents,
    netFinancingCents,
    netCashChangeCents,
    beginningCashCents,
    endingCashCents,
    balanceSheetCashCents,
    reconcilesWithBalanceSheet: endingCashCents === balanceSheetCashCents,
  };
}

/**
 * Derives a Direct-Method Statement of Cash Flows for the given cash account
 * (defaulting to `"1000"`) from immutable double-entry journal entries,
 * classified by counter-account into Financing (`equity`, then `24xx` long-term debt),
 * Investing (`15xx`), or Operating activities (everything else, including interest expense),
 * and reconciles ending cash with the Balance Sheet.
 *
 * With `options`, activities cover entries posted within [from, to]; `beginningCashCents` is
 * the cash balance before `from`, and the reconciliation compares
 * beginning + net change against Balance Sheet cash as of `to`. The period options may also be
 * passed as the second argument (the cash account then defaults to `"1000"`).
 */
export async function getCashFlowStatement(
  db: KernelExecutor,
  cashAccountCodeOrOptions?: string | StatementPeriodOptions,
  options?: StatementPeriodOptions,
): Promise<CashFlowStatement> {
  const cashAccountCode =
    typeof cashAccountCodeOrOptions === "string" && cashAccountCodeOrOptions.length > 0
      ? cashAccountCodeOrOptions
      : "1000";
  const periodOptions =
    typeof cashAccountCodeOrOptions === "object" ? cashAccountCodeOrOptions : options;
  const resolved = await resolveStatementPeriod(db, periodOptions);
  const snapshot = await loadLedgerSnapshot(db);
  return buildCashFlowStatement(snapshot, cashAccountCode, resolved);
}

function buildFinancialStatements(
  snapshot: LedgerSnapshot,
  resolved: ResolvedStatementPeriod,
): FinancialStatements {
  const { fromDate, toDate } = resolved;
  const isAllTime = fromDate === null && toDate === null;

  // Balance Sheet + Trial Balance: cumulative as of `to`.
  const trialBalance = buildTrialBalance(
    snapshot.accounts,
    filterLines(snapshot, (entry) => onOrBefore(entry, toDate)),
  );

  // Income Statement: activity within [from, to]. For a bounded window, period-end closing
  // entries (ADR-0009) are excluded so a closed period still reports its operating results;
  // the all-time view keeps them (closed P&L nets to zero there, as before).
  const incomeTrialBalance = isAllTime
    ? trialBalance
    : buildTrialBalance(
        snapshot.accounts,
        filterLines(
          snapshot,
          (entry) =>
            onOrAfter(entry, fromDate) && onOrBefore(entry, toDate) && !isClosingEntry(entry),
        ),
      );

  const cashFlowStatement = buildCashFlowStatement(snapshot, "1000", resolved);

  const revenueAccounts: StatementAccountLine[] = [];
  const expenseAccounts: StatementAccountLine[] = [];
  for (const acct of incomeTrialBalance.accounts) {
    if (acct.type === "revenue") revenueAccounts.push(toStatementLine(acct, "credit"));
    else if (acct.type === "expense") expenseAccounts.push(toStatementLine(acct, "debit"));
  }

  const assetAccounts: StatementAccountLine[] = [];
  const liabilityAccounts: StatementAccountLine[] = [];
  const equityAccounts: StatementAccountLine[] = [];
  let cumulativeRevenueCents = 0;
  let cumulativeExpenseCents = 0;
  for (const acct of trialBalance.accounts) {
    switch (acct.type) {
      case "revenue":
        cumulativeRevenueCents += acct.creditCents - acct.debitCents;
        break;
      case "expense":
        cumulativeExpenseCents += acct.debitCents - acct.creditCents;
        break;
      case "asset":
        assetAccounts.push(toStatementLine(acct, "debit"));
        break;
      case "liability":
        liabilityAccounts.push(toStatementLine(acct, "credit"));
        break;
      case "equity":
        equityAccounts.push(toStatementLine(acct, "credit"));
        break;
    }
  }

  const totalRevenueCents = revenueAccounts.reduce((sum, a) => sum + a.balanceCents, 0);
  const totalExpenseCents = expenseAccounts.reduce((sum, a) => sum + a.balanceCents, 0);
  const netIncomeCents = totalRevenueCents - totalExpenseCents;

  const totalAssetsCents = assetAccounts.reduce((sum, a) => sum + a.balanceCents, 0);
  const totalLiabilitiesCents = liabilityAccounts.reduce((sum, a) => sum + a.balanceCents, 0);
  const totalEquityCents = equityAccounts.reduce((sum, a) => sum + a.balanceCents, 0);
  // Cumulative net income through `to` not yet closed into 3100 Retained Earnings.
  const retainedEarningsCents = cumulativeRevenueCents - cumulativeExpenseCents;
  const totalLiabilitiesAndEquityCents =
    totalLiabilitiesCents + totalEquityCents + retainedEarningsCents;

  return {
    asOf: toDate ? toDate.toISOString() : new Date().toISOString(),
    period: resolved.period,
    incomeStatement: {
      revenueAccounts,
      expenseAccounts,
      totalRevenueCents,
      totalExpenseCents,
      netIncomeCents,
    },
    balanceSheet: {
      assetAccounts,
      liabilityAccounts,
      equityAccounts,
      totalAssetsCents,
      totalLiabilitiesCents,
      totalEquityCents,
      retainedEarningsCents,
      totalLiabilitiesAndEquityCents,
      equationHolds: totalAssetsCents === totalLiabilitiesAndEquityCents,
    },
    cashFlowStatement,
    trialBalance,
  };
}

/**
 * Derives Income Statement (P&L), Balance Sheet, and Direct-Method Cash Flow Statement
 * directly from the immutable double-entry General Ledger, and verifies the fundamental
 * accounting equation:
 *   Assets = Liabilities + Equity + un-closed Net Income (Retained Earnings)
 *
 * With `options` (a fiscal `periodId` or a `from`/`to` range), the Income Statement and Cash
 * Flow Statement cover entries posted within [from, to] (closing entries excluded from the
 * P&L), while the Balance Sheet and Trial Balance are cumulative as of `to`. Without options
 * the statements cover all time.
 */
export async function getFinancialStatements(
  db: KernelExecutor,
  options?: StatementPeriodOptions,
): Promise<FinancialStatements> {
  const resolved = await resolveStatementPeriod(db, options);
  const snapshot = await loadLedgerSnapshot(db);
  return buildFinancialStatements(snapshot, resolved);
}

/**
 * Computes `getFinancialStatements` for each requested window (in the given order) from a
 * single consistent ledger snapshot. Requires 1..`MAX_COMPARATIVE_PERIODS` windows; every
 * window is validated before any statement is computed.
 */
export async function getComparativeFinancialStatements(
  db: KernelExecutor,
  periods: StatementPeriodOptions[],
): Promise<{ periods: FinancialStatements[] }> {
  if (!Array.isArray(periods) || periods.length === 0) {
    throw new ValidationError("At least one period is required for comparative statements");
  }
  if (periods.length > MAX_COMPARATIVE_PERIODS) {
    throw new ValidationError(
      `At most ${MAX_COMPARATIVE_PERIODS} periods can be compared (received ${periods.length})`,
      { max: MAX_COMPARATIVE_PERIODS, received: periods.length },
    );
  }
  const resolved: ResolvedStatementPeriod[] = [];
  for (const options of periods) {
    resolved.push(await resolveStatementPeriod(db, options));
  }
  const snapshot = await loadLedgerSnapshot(db);
  return { periods: resolved.map((window) => buildFinancialStatements(snapshot, window)) };
}
