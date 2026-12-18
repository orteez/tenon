import type { KernelExecutor } from "./db.js";
import { type TrialBalanceAccount, getTrialBalance } from "./ledger.js";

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

/**
 * Derives live Income Statement (P&L) and Balance Sheet statements directly
 * from the immutable double-entry General Ledger via `getTrialBalance`, and
 * verifies the fundamental accounting equation:
 *   Assets = Liabilities + Equity + Net Income (Retained Earnings)
 */
export async function getFinancialStatements(db: KernelExecutor): Promise<FinancialStatements> {
  const trialBalance = await getTrialBalance(db);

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
  };
}
