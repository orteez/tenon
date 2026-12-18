import { asc } from "drizzle-orm";
import type { KernelExecutor } from "./db.js";
import { type TrialBalance, type TrialBalanceAccount, getTrialBalance } from "./ledger.js";
import {
  type AccountRow,
  type JournalLineRow,
  accounts,
  journalEntries,
  journalLines,
} from "./schema.js";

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
    const investingAccount = counterAccounts.find((a) => a.code.startsWith("15"));

    let category: CashFlowCategory = "operating";
    let primaryAccount: AccountRow | undefined = counterAccounts[0];
    if (equityAccount) {
      category = "financing";
      primaryAccount = equityAccount;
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
 * classified by counter-account into Financing (`equity`), Investing (`15xx`),
 * or Operating activities, and reconciles ending cash with the Balance Sheet.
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
  };
}
