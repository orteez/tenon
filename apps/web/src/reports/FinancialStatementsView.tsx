import { formatMoneyCents } from "@tenon/manifest-sdk";
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  Landmark,
  Scale,
  TrendingUp,
} from "lucide-react";
import type { ReactNode } from "react";
import {
  ALL_TIME_LABEL,
  type PeriodOption,
  PeriodSelector,
  type StatementPeriodDto,
  formatPeriodRange,
} from "./PeriodSelector.js";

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

export type CashFlowCategory = "operating" | "investing" | "financing";

export interface CashFlowLineItemDto {
  entryId?: string;
  postingDate?: string;
  moduleId?: string;
  recordId?: string;
  transitionId?: string;
  description?: string;
  memo?: string;
  counterAccountCode: string;
  counterAccountName: string;
  category: CashFlowCategory;
  amountCents: number;
}

export interface CashFlowStatementDto {
  asOf?: string;
  cashAccountCode: string;
  operatingActivities: CashFlowLineItemDto[];
  investingActivities: CashFlowLineItemDto[];
  financingActivities: CashFlowLineItemDto[];
  netOperatingCents: number;
  netInvestingCents: number;
  netFinancingCents: number;
  netCashChangeCents: number;
  /** Cash at the start of the selected period (absent on pre-Phase-7 kernels). */
  beginningCashCents?: number;
  endingCashCents: number;
  balanceSheetCashCents: number;
  reconcilesWithBalanceSheet: boolean;
}

export interface FinancialStatementsDto {
  asOf?: string;
  /** Reporting window (absent on pre-Phase-7 kernels, which only report all time). */
  period?: StatementPeriodDto;
  incomeStatement: IncomeStatementDto;
  balanceSheet: BalanceSheetDto;
  cashFlowStatement?: CashFlowStatementDto;
}

export interface FinancialStatementsViewProps {
  statements: FinancialStatementsDto | undefined;
  isLoading?: boolean;
  error?: unknown;
  /** Fiscal periods for the selector; the selector is hidden without `onPeriodIdChange`. */
  periods?: readonly PeriodOption[];
  periodsLoading?: boolean;
  periodId?: string | null;
  onPeriodIdChange?: (periodId: string | null) => void;
  comparePeriodId?: string | null;
  onComparePeriodIdChange?: (periodId: string | null) => void;
  /** Result of `GET /api/ledger/statements/compare?periodIds=<periodId>,<comparePeriodId>`. */
  comparison?: readonly FinancialStatementsDto[];
  comparisonLoading?: boolean;
  comparisonError?: unknown;
  /** Extra controls rendered under the reporting-period header (e.g. the schedules panel). */
  toolbar?: ReactNode;
}

function describeApiError(error: unknown): { title: string; detail: string } {
  const status =
    typeof error === "object" && error !== null && "status" in error
      ? (error as { status?: unknown }).status
      : undefined;
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code)
      : undefined;
  const message = error instanceof Error ? error.message : String(error);
  const title =
    status === 404
      ? "Not found"
      : status === 400
        ? "Invalid period request"
        : "Kernel request failed";
  return { title, detail: code ? `[${code}] ${message}` : message };
}

function InlineError({ error, context }: { error: unknown; context?: string }) {
  const { title, detail } = describeApiError(error);
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800"
    >
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <div className="min-w-0">
        <div className="font-semibold">
          {context ? `${context}: ` : ""}
          {title}
        </div>
        <div className="mt-0.5 font-mono text-[11px] break-words">{detail}</div>
      </div>
    </div>
  );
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

function formatSignedMoneyCents(cents: number): string {
  if (cents > 0) return `+${formatMoneyCents(cents)}`;
  if (cents < 0) return `−${formatMoneyCents(Math.abs(cents))}`;
  return formatMoneyCents(0);
}

function formatCashFlowDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "2-digit",
    year: "numeric",
  });
}

function resolveLineDescription(item: CashFlowLineItemDto): string {
  const description = item.description?.trim();
  if (description && description.length > 0) return description;
  const memo = item.memo?.trim();
  if (memo && memo.length > 0) return memo;
  return item.counterAccountName;
}

function signedAmountToneClass(cents: number): string {
  if (cents > 0) return "text-emerald-700";
  if (cents < 0) return "text-rose-700";
  return "text-stone-700";
}

interface CashFlowSectionProps {
  title: string;
  items: readonly CashFlowLineItemDto[];
  subtotalLabel: string;
  subtotalCents: number;
}

function CashFlowSection({ title, items, subtotalLabel, subtotalCents }: CashFlowSectionProps) {
  return (
    <div className="border-b border-stone-200/80 last:border-b-0">
      <div className="bg-stone-50/80 px-5 py-2 text-[10px] font-semibold tracking-wider text-stone-500 uppercase">
        {title}
      </div>

      {items.length > 0 ? (
        <table className="w-full border-collapse text-left text-xs">
          <tbody className="divide-y divide-stone-100">
            {items.map((item, index) => {
              const primaryLabel = resolveLineDescription(item);
              const showCounterName = primaryLabel !== item.counterAccountName;
              const rowKey = `${item.entryId ?? "entry"}-${item.counterAccountCode}-${index}`;

              return (
                <tr key={rowKey} className="hover:bg-stone-50/60">
                  <td className="w-20 py-2.5 pl-5 pr-2 align-top font-mono text-[11px] font-medium text-stone-500">
                    {item.counterAccountCode}
                  </td>
                  <td className="px-2 py-2.5 align-top">
                    <div className="text-stone-800">{primaryLabel}</div>
                    {(showCounterName || item.postingDate || item.entryId) && (
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-stone-400">
                        {showCounterName && <span>{item.counterAccountName}</span>}
                        {item.postingDate && (
                          <span className="font-mono tabular-nums">
                            {formatCashFlowDate(item.postingDate)}
                          </span>
                        )}
                        {item.entryId && (
                          <span className="max-w-[160px] truncate font-mono">{item.entryId}</span>
                        )}
                      </div>
                    )}
                  </td>
                  <td
                    className={`py-2.5 pl-2 pr-5 text-right align-top font-mono font-medium tabular-nums ${signedAmountToneClass(item.amountCents)}`}
                  >
                    {formatSignedMoneyCents(item.amountCents)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <div className="px-5 py-3 text-xs text-stone-400 italic">
          No cash activity in this category
        </div>
      )}

      <div className="flex items-center justify-between border-t border-stone-200/70 bg-stone-50/40 px-5 py-2.5 text-xs">
        <span className="font-medium text-stone-700">{subtotalLabel}</span>
        <span
          className={`font-mono font-semibold tabular-nums ${
            subtotalCents === 0 ? "text-stone-900" : signedAmountToneClass(subtotalCents)
          }`}
        >
          {formatSignedMoneyCents(subtotalCents)}
        </span>
      </div>
    </div>
  );
}

function StatementsBody({
  statements,
  comparative,
}: {
  statements: FinancialStatementsDto;
  comparative?: ReactNode;
}) {
  const { incomeStatement, balanceSheet, cashFlowStatement } = statements;
  const varianceCents = balanceSheet.totalAssetsCents - balanceSheet.totalLiabilitiesAndEquityCents;
  const isNetIncomePositive = incomeStatement.netIncomeCents >= 0;
  const totalEquityWithNetIncomeCents =
    balanceSheet.totalEquityCents + balanceSheet.retainedEarningsCents;
  const cashFlowVarianceCents = cashFlowStatement
    ? cashFlowStatement.endingCashCents - cashFlowStatement.balanceSheetCashCents
    : 0;
  // Older kernels omit beginning cash; derive it so Beginning + Net change = Ending still reads.
  const beginningCashCents = cashFlowStatement
    ? (cashFlowStatement.beginningCashCents ??
      cashFlowStatement.endingCashCents - cashFlowStatement.netCashChangeCents)
    : 0;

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

      {/* Two-Column Statement Grid (replaced by the comparative layout when comparing) */}
      {comparative ?? (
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
      )}

      {/* Statement of Cash Flows (Direct Method) */}
      {cashFlowStatement && (
        <section
          aria-label="Statement of Cash Flows"
          className={`overflow-hidden rounded-xl border bg-white shadow-2xs ${
            cashFlowStatement.reconcilesWithBalanceSheet ? "border-stone-200" : "border-rose-300"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 px-5 py-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <ArrowLeftRight className="h-3.5 w-3.5 text-stone-500" />
              <h2 className="text-xs font-semibold tracking-wider text-stone-700 uppercase">
                Statement of Cash Flows (Direct Method)
              </h2>
              <span className="font-mono text-[10px] text-stone-400 uppercase tabular-nums">
                Cash Account {cashFlowStatement.cashAccountCode}
              </span>
            </div>
            <span
              className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-[10px] font-medium ${
                cashFlowStatement.reconcilesWithBalanceSheet
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                  : "border-rose-200 bg-rose-50 text-rose-800"
              }`}
            >
              {cashFlowStatement.reconcilesWithBalanceSheet ? (
                <CheckCircle2 className="h-3 w-3" />
              ) : (
                <AlertTriangle className="h-3 w-3" />
              )}
              {cashFlowStatement.reconcilesWithBalanceSheet
                ? "Reconciles with Cash"
                : "Out of Balance"}
            </span>
          </div>

          <div>
            <CashFlowSection
              title="Operating Activities"
              items={cashFlowStatement.operatingActivities}
              subtotalLabel="Net Cash from Operating Activities"
              subtotalCents={cashFlowStatement.netOperatingCents}
            />
            <CashFlowSection
              title="Investing Activities"
              items={cashFlowStatement.investingActivities}
              subtotalLabel="Net Cash from Investing Activities"
              subtotalCents={cashFlowStatement.netInvestingCents}
            />
            <CashFlowSection
              title="Financing Activities"
              items={cashFlowStatement.financingActivities}
              subtotalLabel="Net Cash from Financing Activities"
              subtotalCents={cashFlowStatement.netFinancingCents}
            />
          </div>

          <div className="space-y-2.5 border-t-2 border-stone-900 bg-stone-50/70 px-5 py-4">
            <ol
              aria-label="Cash roll-forward"
              className="grid grid-cols-1 gap-2 rounded-lg border border-stone-200/80 bg-white p-3 text-xs sm:grid-cols-[1fr_auto_1fr_auto_1fr] sm:items-center"
            >
              <li className="min-w-0">
                <div className="text-[10px] font-semibold tracking-wider text-stone-500 uppercase">
                  Beginning Cash
                </div>
                <div className="mt-0.5 font-mono text-sm font-semibold text-stone-900 tabular-nums">
                  {formatMoneyCents(beginningCashCents)}
                </div>
              </li>
              <li aria-hidden="true" className="hidden text-stone-300 sm:block">
                →
              </li>
              <li className="min-w-0">
                <div className="text-[10px] font-semibold tracking-wider text-stone-500 uppercase">
                  Net Change
                </div>
                <div
                  className={`mt-0.5 font-mono text-sm font-semibold tabular-nums ${
                    cashFlowStatement.netCashChangeCents === 0
                      ? "text-stone-900"
                      : signedAmountToneClass(cashFlowStatement.netCashChangeCents)
                  }`}
                >
                  {formatSignedMoneyCents(cashFlowStatement.netCashChangeCents)}
                </div>
              </li>
              <li aria-hidden="true" className="hidden text-stone-300 sm:block">
                →
              </li>
              <li className="min-w-0">
                <div className="text-[10px] font-semibold tracking-wider text-stone-500 uppercase">
                  Ending Cash
                </div>
                <div className="mt-0.5 font-mono text-sm font-bold text-stone-900 tabular-nums">
                  {formatMoneyCents(cashFlowStatement.endingCashCents)}
                </div>
              </li>
            </ol>

            <div className="flex items-center justify-between gap-4 text-xs">
              <div>
                <div className="font-semibold tracking-wide text-stone-900 uppercase">
                  Net Change in Cash
                </div>
                <div className="mt-0.5 font-mono text-[11px] text-stone-500">
                  Operating + Investing + Financing
                </div>
              </div>
              <span
                className={`font-mono text-sm font-semibold tabular-nums ${
                  cashFlowStatement.netCashChangeCents === 0
                    ? "text-stone-900"
                    : signedAmountToneClass(cashFlowStatement.netCashChangeCents)
                }`}
              >
                {formatSignedMoneyCents(cashFlowStatement.netCashChangeCents)}
              </span>
            </div>

            <div className="flex items-center justify-between gap-4 border-t border-stone-200/70 pt-2.5 text-xs">
              <span className="font-semibold tracking-wide text-stone-900 uppercase">
                Ending Cash (Statement of Cash Flows)
              </span>
              <span className="font-mono text-base font-bold text-stone-900 tabular-nums">
                {formatMoneyCents(cashFlowStatement.endingCashCents)}
              </span>
            </div>

            <div className="flex items-center justify-between gap-4 text-xs">
              <span className="font-semibold tracking-wide text-stone-900 uppercase">
                Cash per Balance Sheet ({cashFlowStatement.cashAccountCode})
              </span>
              <span
                className={`font-mono text-base font-bold tabular-nums ${
                  cashFlowStatement.reconcilesWithBalanceSheet
                    ? "text-emerald-700"
                    : "text-rose-700"
                }`}
              >
                {formatMoneyCents(cashFlowStatement.balanceSheetCashCents)}
              </span>
            </div>

            {!cashFlowStatement.reconcilesWithBalanceSheet && (
              <div className="flex items-center justify-between gap-4 border-t border-rose-200 pt-2 font-mono text-[11px] font-semibold text-rose-700 tabular-nums">
                <span>Reconciliation Variance (Cash Flow − Balance Sheet)</span>
                <span>{formatSignedMoneyCents(cashFlowVarianceCents)}</span>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Comparative (two-period) layout
// ---------------------------------------------------------------------------

interface ComparativeRow {
  key: string;
  code: string;
  name: string;
  currentCents: number;
  priorCents: number;
  italic?: boolean;
}

interface ComparativeSectionSpec {
  title: string;
  rows: ComparativeRow[];
  subtotalLabel: string;
  subtotalCurrentCents: number;
  subtotalPriorCents: number;
  emptyMessage: string;
}

function mergeAccountRows(
  current: readonly StatementAccountLineDto[],
  prior: readonly StatementAccountLineDto[],
): ComparativeRow[] {
  const byCode = new Map<string, ComparativeRow>();
  for (const acct of current) {
    byCode.set(acct.code, {
      key: acct.code,
      code: acct.code,
      name: acct.name,
      currentCents: acct.balanceCents,
      priorCents: 0,
    });
  }
  for (const acct of prior) {
    const existing = byCode.get(acct.code);
    if (existing) existing.priorCents = acct.balanceCents;
    else
      byCode.set(acct.code, {
        key: acct.code,
        code: acct.code,
        name: acct.name,
        currentCents: 0,
        priorCents: acct.balanceCents,
      });
  }
  return [...byCode.values()].sort((a, b) =>
    a.code.localeCompare(b.code, "en-US", { numeric: true }),
  );
}

function DeltaCell({ currentCents, priorCents }: { currentCents: number; priorCents: number }) {
  const delta = currentCents - priorCents;
  return (
    <td
      className={`py-2 pr-5 pl-2 text-right font-mono whitespace-nowrap tabular-nums ${
        delta === 0 ? "text-stone-400" : signedAmountToneClass(delta)
      }`}
    >
      {formatSignedMoneyCents(delta)}
    </td>
  );
}

interface ComparativeStatementTableProps {
  caption: string;
  currentLabel: string;
  priorLabel: string;
  sections: ComparativeSectionSpec[];
  footer: { label: string; currentCents: number; priorCents: number }[];
}

function ComparativeStatementTable({
  caption,
  currentLabel,
  priorLabel,
  sections,
  footer,
}: ComparativeStatementTableProps) {
  return (
    // `relative` keeps the absolutely-positioned sr-only caption inside the scroll box.
    <div className="relative overflow-x-auto">
      <table className="w-full min-w-[30rem] border-collapse text-left text-xs">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-stone-200 bg-stone-50 text-[10px] font-semibold tracking-wider text-stone-500 uppercase">
            <th scope="col" className="w-16 py-2 pr-2 pl-5">
              Code
            </th>
            <th scope="col" className="px-2 py-2">
              Account
            </th>
            <th scope="col" className="max-w-[9rem] px-2 py-2 text-right">
              <span className="block truncate" title={currentLabel}>
                {currentLabel}
              </span>
            </th>
            <th scope="col" className="max-w-[9rem] px-2 py-2 text-right">
              <span className="block truncate" title={priorLabel}>
                {priorLabel}
              </span>
            </th>
            <th scope="col" className="py-2 pr-5 pl-2 text-right">
              <span aria-hidden="true">Δ</span>
              <span className="sr-only">Change</span>
            </th>
          </tr>
        </thead>
        {sections.map((section) => (
          <tbody key={section.title} className="divide-y divide-stone-100">
            <tr className="bg-stone-50/80">
              <th
                scope="rowgroup"
                colSpan={5}
                className="px-5 py-2 text-left text-[10px] font-semibold tracking-wider text-stone-500 uppercase"
              >
                {section.title}
              </th>
            </tr>
            {section.rows.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-5 py-3 text-stone-400 italic">
                  {section.emptyMessage}
                </td>
              </tr>
            ) : (
              section.rows.map((row) => (
                <tr key={row.key} className="hover:bg-stone-50/60">
                  <td className="py-2 pr-2 pl-5 font-mono text-[11px] font-medium text-stone-500">
                    {row.code}
                  </td>
                  <th
                    scope="row"
                    className={`px-2 py-2 text-left font-normal ${
                      row.italic ? "text-stone-700 italic" : "text-stone-800"
                    }`}
                  >
                    {row.name}
                  </th>
                  <td className="px-2 py-2 text-right font-mono whitespace-nowrap text-stone-900 tabular-nums">
                    {formatMoneyCents(row.currentCents)}
                  </td>
                  <td className="px-2 py-2 text-right font-mono whitespace-nowrap text-stone-500 tabular-nums">
                    {formatMoneyCents(row.priorCents)}
                  </td>
                  <DeltaCell currentCents={row.currentCents} priorCents={row.priorCents} />
                </tr>
              ))
            )}
            <tr className="border-t border-stone-200/70 bg-stone-50/40 font-semibold">
              <th scope="row" colSpan={2} className="py-2 pr-2 pl-5 text-left text-stone-700">
                {section.subtotalLabel}
              </th>
              <td className="px-2 py-2 text-right font-mono whitespace-nowrap text-stone-900 tabular-nums">
                {formatMoneyCents(section.subtotalCurrentCents)}
              </td>
              <td className="px-2 py-2 text-right font-mono whitespace-nowrap text-stone-500 tabular-nums">
                {formatMoneyCents(section.subtotalPriorCents)}
              </td>
              <DeltaCell
                currentCents={section.subtotalCurrentCents}
                priorCents={section.subtotalPriorCents}
              />
            </tr>
          </tbody>
        ))}
        <tfoot>
          {footer.map((row, index) => (
            <tr
              key={row.label}
              className={`bg-stone-50/70 font-bold ${index === 0 ? "border-t-2 border-stone-900" : ""}`}
            >
              <th
                scope="row"
                colSpan={2}
                className="py-3 pr-2 pl-5 text-left text-xs tracking-wide text-stone-900 uppercase"
              >
                {row.label}
              </th>
              <td className="px-2 py-3 text-right font-mono text-sm whitespace-nowrap text-stone-900 tabular-nums">
                {formatMoneyCents(row.currentCents)}
              </td>
              <td className="px-2 py-3 text-right font-mono text-sm whitespace-nowrap text-stone-500 tabular-nums">
                {formatMoneyCents(row.priorCents)}
              </td>
              <DeltaCell currentCents={row.currentCents} priorCents={row.priorCents} />
            </tr>
          ))}
        </tfoot>
      </table>
    </div>
  );
}

function ComparativeStatements({
  current,
  prior,
  currentLabel,
  priorLabel,
}: {
  current: FinancialStatementsDto;
  prior: FinancialStatementsDto;
  currentLabel: string;
  priorLabel: string;
}) {
  const ci = current.incomeStatement;
  const pi = prior.incomeStatement;
  const cb = current.balanceSheet;
  const pb = prior.balanceSheet;

  return (
    <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-2">
      <section
        aria-label="Comparative Income Statement"
        className="min-w-0 overflow-hidden rounded-xl border border-stone-200 bg-white shadow-2xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <TrendingUp className="h-3.5 w-3.5 text-stone-500" />
            <h2 className="text-xs font-semibold tracking-wider text-stone-700 uppercase">
              Income Statement (P&amp;L)
            </h2>
          </div>
          <span className="font-mono text-[10px] text-stone-400 uppercase">Comparative</span>
        </div>
        <ComparativeStatementTable
          caption={`Comparative income statement: ${currentLabel} versus ${priorLabel}`}
          currentLabel={currentLabel}
          priorLabel={priorLabel}
          sections={[
            {
              title: "Revenue",
              rows: mergeAccountRows(ci.revenueAccounts, pi.revenueAccounts),
              subtotalLabel: "Total Revenue",
              subtotalCurrentCents: ci.totalRevenueCents,
              subtotalPriorCents: pi.totalRevenueCents,
              emptyMessage: "No revenue in either period.",
            },
            {
              title: "Expenses",
              rows: mergeAccountRows(ci.expenseAccounts, pi.expenseAccounts),
              subtotalLabel: "Total Expenses",
              subtotalCurrentCents: ci.totalExpenseCents,
              subtotalPriorCents: pi.totalExpenseCents,
              emptyMessage: "No expenses in either period.",
            },
          ]}
          footer={[
            {
              label: "Net Income",
              currentCents: ci.netIncomeCents,
              priorCents: pi.netIncomeCents,
            },
          ]}
        />
      </section>

      <section
        aria-label="Comparative Balance Sheet"
        className="min-w-0 overflow-hidden rounded-xl border border-stone-200 bg-white shadow-2xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Landmark className="h-3.5 w-3.5 text-stone-500" />
            <h2 className="text-xs font-semibold tracking-wider text-stone-700 uppercase">
              Balance Sheet
            </h2>
          </div>
          <span className="font-mono text-[10px] text-stone-400 uppercase">
            As of each period end
          </span>
        </div>
        <ComparativeStatementTable
          caption={`Comparative balance sheet: ${currentLabel} versus ${priorLabel}`}
          currentLabel={currentLabel}
          priorLabel={priorLabel}
          sections={[
            {
              title: "Assets",
              rows: mergeAccountRows(cb.assetAccounts, pb.assetAccounts),
              subtotalLabel: "Total Assets",
              subtotalCurrentCents: cb.totalAssetsCents,
              subtotalPriorCents: pb.totalAssetsCents,
              emptyMessage: "No asset balances.",
            },
            {
              title: "Liabilities",
              rows: mergeAccountRows(cb.liabilityAccounts, pb.liabilityAccounts),
              subtotalLabel: "Total Liabilities",
              subtotalCurrentCents: cb.totalLiabilitiesCents,
              subtotalPriorCents: pb.totalLiabilitiesCents,
              emptyMessage: "No liability balances.",
            },
            {
              title: "Equity & Current Period Net Income",
              rows: [
                ...mergeAccountRows(cb.equityAccounts, pb.equityAccounts),
                {
                  key: "__net_income__",
                  code: "NI",
                  name: "Current Period Net Income (Retained Earnings)",
                  currentCents: cb.retainedEarningsCents,
                  priorCents: pb.retainedEarningsCents,
                  italic: true,
                },
              ],
              subtotalLabel: "Total Equity & Net Income",
              subtotalCurrentCents: cb.totalEquityCents + cb.retainedEarningsCents,
              subtotalPriorCents: pb.totalEquityCents + pb.retainedEarningsCents,
              emptyMessage: "No equity balances.",
            },
          ]}
          footer={[
            {
              label: "Total Assets",
              currentCents: cb.totalAssetsCents,
              priorCents: pb.totalAssetsCents,
            },
            {
              label: "Total Liabilities & Equity",
              currentCents: cb.totalLiabilitiesAndEquityCents,
              priorCents: pb.totalLiabilitiesAndEquityCents,
            },
          ]}
        />
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Public view: period header + selector, loading/error states, single or comparative body
// ---------------------------------------------------------------------------

function pickPeriod(
  list: readonly FinancialStatementsDto[],
  periodId: string,
  fallbackIndex: number,
): FinancialStatementsDto | undefined {
  return list.find((s) => s.period?.periodId === periodId) ?? list[fallbackIndex];
}

export function FinancialStatementsView({
  statements,
  isLoading = false,
  error,
  periods,
  periodsLoading = false,
  periodId = null,
  onPeriodIdChange,
  comparePeriodId = null,
  onComparePeriodIdChange,
  comparison,
  comparisonLoading = false,
  comparisonError,
  toolbar,
}: FinancialStatementsViewProps) {
  const selectedPeriod = periodId ? periods?.find((p) => p.id === periodId) : undefined;
  const comparePeriod = comparePeriodId
    ? periods?.find((p) => p.id === comparePeriodId)
    : undefined;

  const reported = statements?.period;
  const label = reported?.label ?? selectedPeriod?.name ?? ALL_TIME_LABEL;
  const range =
    formatPeriodRange(reported?.from, reported?.to) ??
    (selectedPeriod ? formatPeriodRange(selectedPeriod.startDate, selectedPeriod.endDate) : null);
  // A kernel without period support ignores `?periodId=` and answers with all-time figures.
  const periodIgnored =
    statements !== undefined && periodId !== null && reported?.periodId !== periodId;

  const comparing = periodId !== null && comparePeriodId !== null;
  const comparisonPair =
    comparing && comparison && comparison.length >= 2
      ? {
          current: pickPeriod(comparison, periodId, 0),
          prior: pickPeriod(comparison, comparePeriodId, 1),
        }
      : undefined;
  const currentLabel = comparisonPair?.current?.period?.label ?? selectedPeriod?.name ?? "Current";
  const priorLabel = comparisonPair?.prior?.period?.label ?? comparePeriod?.name ?? "Comparison";

  return (
    <div className="space-y-5">
      <section
        aria-label="Reporting period"
        className="flex flex-wrap items-end justify-between gap-4 rounded-xl border border-stone-200 bg-white px-5 py-4 shadow-2xs"
      >
        <div className="min-w-0">
          <div className="text-[10px] font-semibold tracking-wider text-stone-500 uppercase">
            Reporting period
          </div>
          <h2 className="mt-0.5 flex flex-wrap items-center gap-2 text-sm font-semibold text-stone-900">
            <span className="break-words">{label}</span>
            {selectedPeriod && selectedPeriod.status !== "open" && (
              <span className="rounded border border-stone-300 bg-stone-50 px-1.5 py-px font-mono text-[9px] font-semibold tracking-wider text-stone-500 uppercase">
                {selectedPeriod.status}
              </span>
            )}
            {comparing && (
              <span className="text-xs font-normal text-stone-500">
                vs {comparePeriod?.name ?? priorLabel}
              </span>
            )}
          </h2>
          <div className="mt-0.5 font-mono text-[11px] text-stone-500 tabular-nums">
            {range ?? "Inception to date"}
          </div>
        </div>
        {onPeriodIdChange && (
          <PeriodSelector
            idPrefix="statements"
            periods={periods}
            periodsLoading={periodsLoading}
            value={periodId}
            onChange={onPeriodIdChange}
            compare={
              onComparePeriodIdChange
                ? { value: comparePeriodId, onChange: onComparePeriodIdChange }
                : undefined
            }
          />
        )}
      </section>

      {toolbar}

      {periodIgnored && (
        <p className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
          <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            {`The kernel did not scope these statements to ${selectedPeriod?.name ?? "the period"}; figures shown are all-time.`}
          </span>
        </p>
      )}

      {statements && error ? <InlineError error={error} context="Refresh failed" /> : null}
      {comparing && comparisonError ? (
        <InlineError error={comparisonError} context="Comparison unavailable" />
      ) : null}
      {comparing && comparisonLoading && !comparisonPair && (
        <div aria-live="polite" className="text-[11px] text-stone-400">
          Loading comparison…
        </div>
      )}

      {statements ? (
        <StatementsBody
          statements={statements}
          comparative={
            comparisonPair?.current && comparisonPair.prior ? (
              <ComparativeStatements
                current={comparisonPair.current}
                prior={comparisonPair.prior}
                currentLabel={currentLabel}
                priorLabel={priorLabel}
              />
            ) : undefined
          }
        />
      ) : error ? (
        <InlineError error={error} />
      ) : (
        <div
          aria-live="polite"
          className="rounded-lg border border-stone-200 bg-white p-8 text-center text-xs text-stone-400"
        >
          {isLoading
            ? "Loading live financial statements from kernel..."
            : "Financial statements unavailable."}
        </div>
      )}
    </div>
  );
}
