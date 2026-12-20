import type { AccountType } from "@tenon/manifest-sdk";
import { asc, eq } from "drizzle-orm";
import type { KernelExecutor } from "./db.js";
import { AccountNotFoundError } from "./errors.js";
import {
  type AccountRow,
  type JournalLineRow,
  accounts,
  journalEntries,
  journalLines,
} from "./schema.js";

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
 */
export async function getTrialBalance(db: KernelExecutor): Promise<TrialBalance> {
  const [allAccounts, allLines] = await Promise.all([
    db.select().from(accounts),
    db.select().from(journalLines),
  ]);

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
  endingCashCents: number;
  balanceSheetCashCents: number;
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
  asOf: string;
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

async function buildCashFlowStatement(
  db: KernelExecutor,
  cashAccountCode: string,
  trialBalance: TrialBalance,
): Promise<CashFlowStatement> {
  const [allAccounts, allEntries, allLines] = await Promise.all([
    db.select().from(accounts),
    db
      .select()
      .from(journalEntries)
      .orderBy(asc(journalEntries.postingDate), asc(journalEntries.createdAt)),
    db.select().from(journalLines),
  ]);

  const accountMap = new Map<string, AccountRow>(allAccounts.map((a) => [a.code, a]));
  const linesByEntry = new Map<string, JournalLineRow[]>();
  for (const line of allLines) {
    const bucket = linesByEntry.get(line.journalEntryId) ?? [];
    bucket.push(line);
    linesByEntry.set(line.journalEntryId, bucket);
  }

  const operatingActivities: CashFlowLineItem[] = [];
  const investingActivities: CashFlowLineItem[] = [];
  const financingActivities: CashFlowLineItem[] = [];

  for (const entry of allEntries) {
    const entryLines = linesByEntry.get(entry.id) ?? [];
    let cashDeltaCents = 0;
    let touchesCash = false;

    for (const line of entryLines) {
      if (line.accountCode === cashAccountCode) {
        touchesCash = true;
        cashDeltaCents += line.side === "debit" ? line.amountCents : -line.amountCents;
      }
    }

    if (!touchesCash || cashDeltaCents === 0) {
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
  const endingCashCents = netCashChangeCents;

  const cashTrialAccount = trialBalance.accounts.find((a) => a.code === cashAccountCode);
  const balanceSheetCashCents = cashTrialAccount
    ? cashTrialAccount.debitCents - cashTrialAccount.creditCents
    : 0;

  return {
    cashAccountCode,
    operatingActivities,
    investingActivities,
    financingActivities,
    netOperatingCents,
    netInvestingCents,
    netFinancingCents,
    netCashChangeCents,
    endingCashCents,
    balanceSheetCashCents,
    reconcilesWithBalanceSheet: endingCashCents === balanceSheetCashCents,
  };
}

/**
 * Derives a Direct-Method Statement of Cash Flows for the given cash account
 * (defaulting to `"1000"`) from immutable double-entry journal entries,
 * classified by counter-account into Financing (`equity`, then `24xx` long-term debt),
 * Investing (`15xx`), or Operating activities (everything else, including interest expense), and reconciles ending cash with the Balance Sheet.
 */
export async function getCashFlowStatement(
  db: KernelExecutor,
  cashAccountCode = "1000",
): Promise<CashFlowStatement> {
  const trialBalance = await getTrialBalance(db);
  return buildCashFlowStatement(db, cashAccountCode, trialBalance);
}

/**
 * Derives live Income Statement (P&L), Balance Sheet, and Direct-Method Cash Flow
 * Statement directly from the immutable double-entry General Ledger via
 * `getTrialBalance`, and verifies the fundamental accounting equation:
 *   Assets = Liabilities + Equity + Net Income (Retained Earnings)
 */
export async function getFinancialStatements(db: KernelExecutor): Promise<FinancialStatements> {
  const trialBalance = await getTrialBalance(db);
  const cashFlowStatement = await buildCashFlowStatement(db, "1000", trialBalance);

  const revenueAccounts: StatementAccountLine[] = [];
  const expenseAccounts: StatementAccountLine[] = [];
  const assetAccounts: StatementAccountLine[] = [];
  const liabilityAccounts: StatementAccountLine[] = [];
  const equityAccounts: StatementAccountLine[] = [];

  for (const acct of trialBalance.accounts) {
    switch (acct.type) {
      case "revenue":
        revenueAccounts.push(toStatementLine(acct, "credit"));
        break;
      case "expense":
        expenseAccounts.push(toStatementLine(acct, "debit"));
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
  const retainedEarningsCents = netIncomeCents;
  const totalLiabilitiesAndEquityCents =
    totalLiabilitiesCents + totalEquityCents + retainedEarningsCents;

  return {
    asOf: new Date().toISOString(),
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
