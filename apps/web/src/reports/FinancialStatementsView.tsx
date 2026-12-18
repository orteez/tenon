import { formatMoneyCents } from "@tenon/manifest-sdk";
import { AlertTriangle, CheckCircle2, Landmark, Scale, TrendingUp } from "lucide-react";

export interface StatementAccountLineDto {
  code: string;
  name: string;
  type: string;
  normalBalance: string;
  debitCents: number;
  creditCents: number;
  balanceCents: number;
}

export interface IncomeStatementDto {
  revenueAccounts: StatementAccountLineDto[];
  expenseAccounts: StatementAccountLineDto[];
  totalRevenueCents: number;
  totalExpenseCents: number;
  netIncomeCents: number;
}

export interface BalanceSheetDto {
  assetAccounts: StatementAccountLineDto[];
  liabilityAccounts: StatementAccountLineDto[];
  equityAccounts: StatementAccountLineDto[];
  totalAssetsCents: number;
  totalLiabilitiesCents: number;
  totalEquityCents: number;
  retainedEarningsCents: number;
  totalLiabilitiesAndEquityCents: number;
  equationHolds: boolean;
}

export interface FinancialStatementsDto {
  asOf?: string;
  incomeStatement: IncomeStatementDto;
  balanceSheet: BalanceSheetDto;
}

export interface FinancialStatementsViewProps {
  statements: FinancialStatementsDto;
}

interface StatementSectionProps {
  title: string;
  accounts: readonly StatementAccountLineDto[];
  subtotalLabel: string;
  subtotalCents: number;
  emptyMessage: string;
  extraRow?: {
    code: string;
    name: string;
    balanceCents: number;
    tone?: "default" | "positive" | "negative";
  };
}

function StatementSection({
  title,
  accounts,
  subtotalLabel,
  subtotalCents,
  emptyMessage,
  extraRow,
}: StatementSectionProps) {
  const hasRows = accounts.length > 0 || extraRow !== undefined;

  return (
    <div className="border-b border-stone-200/80 last:border-b-0">
      <div className="bg-stone-50/80 px-5 py-2 text-[10px] font-semibold tracking-wider text-stone-500 uppercase">
        {title}
      </div>

      {hasRows ? (
        <table className="w-full border-collapse text-left text-xs">
          <tbody className="divide-y divide-stone-100">
            {accounts.map((acct) => (
              <tr key={acct.code} className="hover:bg-stone-50/60">
                <td className="w-20 py-2.5 pl-5 pr-2 font-mono text-[11px] font-medium text-stone-500">
                  {acct.code}
                </td>
                <td className="px-2 py-2.5 text-stone-800">{acct.name}</td>
                <td className="py-2.5 pl-2 pr-5 text-right font-mono text-stone-900 tabular-nums">
                  {formatMoneyCents(acct.balanceCents)}
                </td>
              </tr>
            ))}
            {extraRow && (
              <tr className="bg-stone-50/30 hover:bg-stone-50/70">
                <td className="w-20 py-2.5 pl-5 pr-2 font-mono text-[11px] font-medium text-stone-400">
                  {extraRow.code}
                </td>
                <td className="px-2 py-2.5 text-stone-700 italic">{extraRow.name}</td>
                <td
                  className={`py-2.5 pl-2 pr-5 text-right font-mono font-medium tabular-nums ${
                    extraRow.tone === "positive"
                      ? "text-emerald-700"
                      : extraRow.tone === "negative"
                        ? "text-rose-700"
                        : "text-stone-900"
                  }`}
                >
                  {formatMoneyCents(extraRow.balanceCents)}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      ) : (
        <div className="px-5 py-3 text-xs text-stone-400 italic">{emptyMessage}</div>
      )}

      <div className="flex items-center justify-between border-t border-stone-200/70 bg-stone-50/40 px-5 py-2.5 text-xs">
        <span className="font-medium text-stone-700">{subtotalLabel}</span>
        <span className="font-mono font-semibold text-stone-900 tabular-nums">
          {formatMoneyCents(subtotalCents)}
        </span>
      </div>
    </div>
  );
}

export function FinancialStatementsView({ statements }: FinancialStatementsViewProps) {
  const { incomeStatement, balanceSheet } = statements;
  const varianceCents = balanceSheet.totalAssetsCents - balanceSheet.totalLiabilitiesAndEquityCents;
  const isNetIncomePositive = incomeStatement.netIncomeCents >= 0;
  const totalEquityWithNetIncomeCents =
    balanceSheet.totalEquityCents + balanceSheet.retainedEarningsCents;

  return (
    <div className="space-y-5">
      {/* Live Accounting Equation Proof Banner */}
      <section
        aria-label="Accounting equation verification"
        className={`rounded-xl border bg-white shadow-2xs ${
          balanceSheet.equationHolds ? "border-emerald-200/90" : "border-rose-300"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200/80 px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <Scale
              className={`h-4 w-4 ${
                balanceSheet.equationHolds ? "text-emerald-700" : "text-rose-700"
              }`}
            />
            <span className="text-xs font-semibold tracking-wider text-stone-800 uppercase">
              Accounting Equation
            </span>
            <span className="font-mono text-[11px] text-stone-500">
              Assets = Liabilities + Equity + Net Income
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {statements.asOf && (
              <span className="font-mono text-[11px] text-stone-400 tabular-nums">
                As of{" "}
                {Number.isNaN(new Date(statements.asOf).getTime())
                  ? statements.asOf
                  : new Date(statements.asOf).toLocaleString("en-US", {
                      month: "short",
                      day: "2-digit",
                      year: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                      hour12: false,
                    })}
              </span>
            )}
            <span
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-0.5 font-mono text-[11px] font-semibold tracking-tight ${
                balanceSheet.equationHolds
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                  : "border-rose-200 bg-rose-50 text-rose-800"
              }`}
            >
              {balanceSheet.equationHolds ? (
                <CheckCircle2 className="h-3.5 w-3.5" />
              ) : (
                <AlertTriangle className="h-3.5 w-3.5" />
              )}
              {balanceSheet.equationHolds ? "EQUATION HOLDS" : "IMBALANCED"}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 px-5 py-4 lg:grid-cols-5">
          <div className="rounded-lg border border-stone-200/80 bg-stone-50/70 px-3.5 py-2.5">
            <div className="text-[10px] font-semibold tracking-wider text-stone-500 uppercase">
              Total Assets
            </div>
            <div className="mt-1 font-mono text-sm font-semibold text-stone-900 tabular-nums">
              {formatMoneyCents(balanceSheet.totalAssetsCents)}
            </div>
          </div>

          <div className="rounded-lg border border-stone-200/80 bg-stone-50/70 px-3.5 py-2.5">
            <div className="text-[10px] font-semibold tracking-wider text-stone-500 uppercase">
              Liabilities
            </div>
            <div className="mt-1 font-mono text-sm font-semibold text-stone-900 tabular-nums">
              {formatMoneyCents(balanceSheet.totalLiabilitiesCents)}
            </div>
          </div>

          <div className="rounded-lg border border-stone-200/80 bg-stone-50/70 px-3.5 py-2.5">
            <div className="text-[10px] font-semibold tracking-wider text-stone-500 uppercase">
              Equity
            </div>
            <div className="mt-1 font-mono text-sm font-semibold text-stone-900 tabular-nums">
              {formatMoneyCents(balanceSheet.totalEquityCents)}
            </div>
          </div>

          <div className="rounded-lg border border-stone-200/80 bg-stone-50/70 px-3.5 py-2.5">
            <div className="text-[10px] font-semibold tracking-wider text-stone-500 uppercase">
              Net Income
            </div>
            <div
              className={`mt-1 font-mono text-sm font-semibold tabular-nums ${
                balanceSheet.retainedEarningsCents >= 0 ? "text-emerald-700" : "text-rose-700"
              }`}
            >
              {formatMoneyCents(balanceSheet.retainedEarningsCents)}
            </div>
          </div>

          <div
            className={`col-span-2 rounded-lg border px-3.5 py-2.5 lg:col-span-1 ${
              balanceSheet.equationHolds
                ? "border-emerald-200/80 bg-emerald-50/40"
                : "border-rose-200 bg-rose-50/60"
            }`}
          >
            <div className="text-[10px] font-semibold tracking-wider text-stone-500 uppercase">
              Liab. + Equity + NI
            </div>
            <div
              className={`mt-1 font-mono text-sm font-semibold tabular-nums ${
                balanceSheet.equationHolds ? "text-emerald-800" : "text-rose-800"
              }`}
            >
              {formatMoneyCents(balanceSheet.totalLiabilitiesAndEquityCents)}
            </div>
            {!balanceSheet.equationHolds && (
              <div className="mt-0.5 font-mono text-[10px] text-rose-700 tabular-nums">
                Variance: {formatMoneyCents(varianceCents)}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Two-Column Statement Grid */}
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
        {/* Income Statement (P&L) */}
        <section
          aria-label="Income Statement"
          className="overflow-hidden rounded-xl border border-stone-200 bg-white shadow-2xs"
        >
          <div className="flex items-center justify-between border-b border-stone-200 px-5 py-3.5">
            <div className="flex items-center gap-2">
              <TrendingUp className="h-3.5 w-3.5 text-stone-500" />
              <h2 className="text-xs font-semibold tracking-wider text-stone-700 uppercase">
                Income Statement (P&amp;L)
              </h2>
            </div>
            <span className="font-mono text-[10px] text-stone-400 uppercase">
              Revenue − Expenses
            </span>
          </div>

          <div>
            <StatementSection
              title="Revenue"
              accounts={incomeStatement.revenueAccounts}
              subtotalLabel="Total Revenue"
              subtotalCents={incomeStatement.totalRevenueCents}
              emptyMessage="No revenue accounts posted in this period."
            />
            <StatementSection
              title="Expenses"
              accounts={incomeStatement.expenseAccounts}
              subtotalLabel="Total Expenses"
              subtotalCents={incomeStatement.totalExpenseCents}
              emptyMessage="No expense accounts posted in this period."
            />
          </div>

          <div className="flex items-center justify-between border-t-2 border-stone-900 bg-stone-50/70 px-5 py-4">
            <div>
              <div className="text-xs font-semibold tracking-wide text-stone-900 uppercase">
                Net Income
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-stone-500 tabular-nums">
                {formatMoneyCents(incomeStatement.totalRevenueCents)} −{" "}
                {formatMoneyCents(incomeStatement.totalExpenseCents)}
              </div>
            </div>
            <div
              className={`font-mono text-lg font-bold tabular-nums ${
                isNetIncomePositive ? "text-emerald-700" : "text-rose-700"
              }`}
            >
              {formatMoneyCents(incomeStatement.netIncomeCents)}
            </div>
          </div>
        </section>

        {/* Balance Sheet */}
        <section
          aria-label="Balance Sheet"
          className="overflow-hidden rounded-xl border border-stone-200 bg-white shadow-2xs"
        >
          <div className="flex items-center justify-between border-b border-stone-200 px-5 py-3.5">
            <div className="flex items-center gap-2">
              <Landmark className="h-3.5 w-3.5 text-stone-500" />
              <h2 className="text-xs font-semibold tracking-wider text-stone-700 uppercase">
                Balance Sheet
              </h2>
            </div>
            <span
              className={`rounded-md border px-2 py-0.5 font-mono text-[10px] font-medium ${
                balanceSheet.equationHolds
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                  : "border-rose-200 bg-rose-50 text-rose-800"
              }`}
            >
              {balanceSheet.equationHolds ? "Balanced" : "Out of Balance"}
            </span>
          </div>

          <div>
            <StatementSection
              title="Assets"
              accounts={balanceSheet.assetAccounts}
              subtotalLabel="Total Assets"
              subtotalCents={balanceSheet.totalAssetsCents}
              emptyMessage="No asset accounts posted."
            />
            <StatementSection
              title="Liabilities"
              accounts={balanceSheet.liabilityAccounts}
              subtotalLabel="Total Liabilities"
              subtotalCents={balanceSheet.totalLiabilitiesCents}
              emptyMessage="No liability accounts posted."
            />
            <StatementSection
              title="Equity & Current Period Net Income"
              accounts={balanceSheet.equityAccounts}
              extraRow={{
                code: "NI",
                name: "Current Period Net Income (Retained Earnings)",
                balanceCents: balanceSheet.retainedEarningsCents,
                tone: balanceSheet.retainedEarningsCents >= 0 ? "positive" : "negative",
              }}
              subtotalLabel="Total Equity & Net Income"
              subtotalCents={totalEquityWithNetIncomeCents}
              emptyMessage="No equity accounts posted."
            />
          </div>

          <div className="space-y-2 border-t-2 border-stone-900 bg-stone-50/70 px-5 py-4">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold tracking-wide text-stone-900 uppercase">
                Total Assets
              </span>
              <span className="font-mono text-base font-bold text-stone-900 tabular-nums">
                {formatMoneyCents(balanceSheet.totalAssetsCents)}
              </span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold tracking-wide text-stone-900 uppercase">
                Total Liabilities &amp; Equity
              </span>
              <span
                className={`font-mono text-base font-bold tabular-nums ${
                  balanceSheet.equationHolds ? "text-emerald-700" : "text-rose-700"
                }`}
              >
                {formatMoneyCents(balanceSheet.totalLiabilitiesAndEquityCents)}
              </span>
            </div>
            {!balanceSheet.equationHolds && (
              <div className="flex items-center justify-between border-t border-rose-200 pt-2 font-mono text-[11px] font-semibold text-rose-700 tabular-nums">
                <span>Imbalance Variance (Assets − L&amp;E)</span>
                <span>{formatMoneyCents(varianceCents)}</span>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
