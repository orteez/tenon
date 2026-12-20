import { useQuery } from "@tanstack/react-query";
import { formatMoneyCents } from "@tenon/manifest-sdk";
import { AlertTriangle, BookOpen, CheckCircle2, RotateCcw, Scale, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ALL_TIME_LABEL,
  type PeriodOption,
  PeriodSelector,
  formatPeriodDate,
} from "./PeriodSelector.js";

export type AccountTypeDto = "asset" | "liability" | "equity" | "revenue" | "expense";

export interface TrialBalanceLineDto {
  accountCode: string;
  accountName: string;
  accountType: AccountTypeDto;
  debitCents: number;
  creditCents: number;
  /** Signed relative to the account's normal balance (positive = normal side). */
  balanceCents: number;
  normalBalance: "debit" | "credit";
  /** Normal balance opposite to the type's natural side (e.g. accumulated depreciation). */
  isContra: boolean;
}

export interface TrialBalanceDto {
  lines: TrialBalanceLineDto[];
  totalDebitCents: number;
  totalCreditCents: number;
  isBalanced: boolean;
  generatedAt: string;
}

export interface AccountLedgerEntryDto {
  journalEntryId: string;
  postedAt: string;
  memo: string | null;
  moduleId: string | null;
  recordId: string | null;
  debitCents: number;
  creditCents: number;
  runningBalanceCents: number;
  reversedEntryId: string | null;
}

export interface AccountLedgerDto {
  accountCode: string;
  accountName: string;
  accountType: AccountTypeDto;
  entries: AccountLedgerEntryDto[];
  endingBalanceCents: number;
}

export interface TrialBalanceViewProps {
  trialBalance: TrialBalanceDto | undefined;
  isLoading: boolean;
  error: unknown;
  /** Loads the general-ledger drill-down for one account (react-query key `["account-ledger", code]`). */
  loadAccountLedger: (accountCode: string) => Promise<AccountLedgerDto>;
  /** Fiscal periods for the selector; the selector is hidden without `onPeriodIdChange`. */
  periods?: readonly PeriodOption[];
  periodsLoading?: boolean;
  /** `null` = all time; otherwise the trial balance is as of that period's end. */
  periodId?: string | null;
  onPeriodIdChange?: (periodId: string | null) => void;
}

export const ACCOUNT_LEDGER_QUERY_KEY = "account-ledger";

const ACCOUNT_TYPE_ORDER: readonly AccountTypeDto[] = [
  "asset",
  "liability",
  "equity",
  "revenue",
  "expense",
];

const ACCOUNT_TYPE_LABELS: Record<AccountTypeDto, string> = {
  asset: "Assets",
  liability: "Liabilities",
  equity: "Equity",
  revenue: "Revenue",
  expense: "Expenses",
};

function compareAccountCodes(a: string, b: string): number {
  return a.localeCompare(b, "en-US", { numeric: true });
}

function formatDateTime(iso: string | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("en-US", {
    month: "short",
    day: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function formatDate(iso: string | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" });
}

/** Blank for zero so DR/CR columns read like a printed ledger. */
function formatSideCents(cents: number): string {
  return cents === 0 ? "" : formatMoneyCents(cents);
}

function balanceToneClass(cents: number): string {
  return cents < 0 ? "text-rose-700" : "text-stone-900";
}

function describeError(error: unknown): { title: string; detail: string } {
  const status =
    typeof error === "object" && error !== null && "status" in error
      ? (error as { status?: unknown }).status
      : undefined;
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code)
      : undefined;
  const message = error instanceof Error ? error.message : String(error);
  if (status === 404) {
    return { title: "Not found", detail: message };
  }
  return { title: "Kernel request failed", detail: code ? `[${code}] ${message}` : message };
}

function ErrorPanel({ error }: { error: unknown }) {
  const { title, detail } = describeError(error);
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800"
    >
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <div>
        <div className="font-semibold">{title}</div>
        <div className="mt-0.5 font-mono text-[11px]">{detail}</div>
      </div>
    </div>
  );
}

interface AccountLedgerPanelProps {
  line: TrialBalanceLineDto;
  loadAccountLedger: (accountCode: string) => Promise<AccountLedgerDto>;
  onClose: () => void;
}

function AccountLedgerPanel({ line, loadAccountLedger, onClose }: AccountLedgerPanelProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const ledgerQuery = useQuery({
    queryKey: [ACCOUNT_LEDGER_QUERY_KEY, line.accountCode],
    queryFn: () => loadAccountLedger(line.accountCode),
    retry: (failureCount, error) =>
      (error as { status?: number }).status !== 404 && failureCount < 2,
  });

  // Move focus to the drill-down when it opens (the panel is keyed by account code).
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  const ledger = ledgerQuery.data;
  const headingId = `account-ledger-heading-${line.accountCode}`;

  return (
    <section
      id="account-ledger-panel"
      aria-labelledby={headingId}
      className="overflow-hidden rounded-xl border border-stone-200 bg-white shadow-2xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 px-5 py-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <BookOpen className="h-3.5 w-3.5 text-stone-500" />
          <h2
            id={headingId}
            ref={headingRef}
            tabIndex={-1}
            className="text-xs font-semibold tracking-wider text-stone-700 uppercase focus:outline-none"
          >
            General Ledger · {line.accountCode} {ledger?.accountName ?? line.accountName}
          </h2>
          <span className="font-mono text-[10px] text-stone-400 uppercase">
            {ledger?.accountType ?? line.accountType}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close account ledger"
          className="inline-flex items-center gap-1 rounded border border-stone-200 bg-white px-2 py-0.5 text-[11px] font-medium text-stone-600 hover:bg-stone-100"
        >
          <X className="h-3 w-3" />
          Close
        </button>
      </div>

      {ledgerQuery.isPending ? (
        <div aria-live="polite" className="px-5 py-8 text-center text-xs text-stone-400">
          Loading account ledger from kernel...
        </div>
      ) : ledgerQuery.isError ? (
        <div className="p-5">
          <ErrorPanel error={ledgerQuery.error} />
        </div>
      ) : ledger && ledger.entries.length === 0 ? (
        <div className="px-5 py-8 text-center text-xs text-stone-400 italic">
          No journal lines have been posted to this account.
        </div>
      ) : ledger ? (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <caption className="sr-only">
              Journal lines posted to account {ledger.accountCode} {ledger.accountName}
            </caption>
            <thead>
              <tr className="border-b border-stone-200 bg-stone-50 text-[11px] font-medium text-stone-500 uppercase">
                <th scope="col" className="px-5 py-2.5">
                  Date
                </th>
                <th scope="col" className="px-3 py-2.5">
                  Memo
                </th>
                <th scope="col" className="px-3 py-2.5">
                  Source
                </th>
                <th scope="col" className="px-3 py-2.5 text-right">
                  Debit
                </th>
                <th scope="col" className="px-3 py-2.5 text-right">
                  Credit
                </th>
                <th scope="col" className="px-5 py-2.5 text-right">
                  Running Balance
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {ledger.entries.map((entry, index) => (
                <tr
                  key={`${entry.journalEntryId}-${index}`}
                  className={entry.reversedEntryId ? "bg-amber-50/40" : "hover:bg-stone-50/60"}
                >
                  <td className="px-5 py-2.5 align-top font-mono text-[11px] whitespace-nowrap text-stone-600 tabular-nums">
                    {formatDate(entry.postedAt)}
                  </td>
                  <td className="px-3 py-2.5 align-top">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={entry.memo ? "text-stone-800" : "text-stone-400 italic"}>
                        {entry.memo ?? "No memo"}
                      </span>
                      {entry.reversedEntryId && (
                        <span
                          className="inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-900"
                          title={`Reverses entry ${entry.reversedEntryId}`}
                        >
                          <RotateCcw className="h-2.5 w-2.5" aria-hidden="true" />
                          REVERSAL
                          <span className="sr-only"> of entry {entry.reversedEntryId}</span>
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 max-w-[220px] truncate font-mono text-[10px] text-stone-400">
                      {entry.journalEntryId}
                    </div>
                  </td>
                  <td className="px-3 py-2.5 align-top font-mono text-[11px] text-stone-500">
                    {entry.moduleId ? (
                      <>
                        <div className="text-stone-700">{entry.moduleId}</div>
                        {entry.recordId && (
                          <div className="max-w-[160px] truncate text-[10px] text-stone-400">
                            {entry.recordId}
                          </div>
                        )}
                      </>
                    ) : (
                      <span className="text-stone-400">Kernel</span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-right align-top font-mono text-stone-700 tabular-nums">
                    {formatSideCents(entry.debitCents)}
                  </td>
                  <td className="px-3 py-2.5 text-right align-top font-mono text-stone-700 tabular-nums">
                    {formatSideCents(entry.creditCents)}
                  </td>
                  <td
                    className={`px-5 py-2.5 text-right align-top font-mono font-medium tabular-nums ${balanceToneClass(entry.runningBalanceCents)}`}
                  >
                    {formatMoneyCents(entry.runningBalanceCents)}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-stone-900 bg-stone-50/70">
                <th
                  scope="row"
                  colSpan={5}
                  className="px-5 py-3 text-left text-xs font-semibold tracking-wide text-stone-900 uppercase"
                >
                  Ending Balance ({ledger.entries.length}{" "}
                  {ledger.entries.length === 1 ? "line" : "lines"})
                </th>
                <td
                  className={`px-5 py-3 text-right font-mono text-sm font-bold tabular-nums ${balanceToneClass(ledger.endingBalanceCents)}`}
                >
                  {formatMoneyCents(ledger.endingBalanceCents)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      ) : null}
    </section>
  );
}

export function TrialBalanceView({
  trialBalance,
  isLoading,
  error,
  loadAccountLedger,
  periods,
  periodsLoading = false,
  periodId = null,
  onPeriodIdChange,
}: TrialBalanceViewProps) {
  const [selectedAccountCode, setSelectedAccountCode] = useState<string | null>(null);
  const selectedPeriod = periodId ? periods?.find((p) => p.id === periodId) : undefined;

  const periodBar = (
    <section
      aria-label="Trial balance period"
      className="flex flex-wrap items-end justify-between gap-4 rounded-xl border border-stone-200 bg-white px-5 py-4 shadow-2xs"
    >
      <div className="min-w-0">
        <div className="text-[10px] font-semibold tracking-wider text-stone-500 uppercase">
          Balances as of
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-sm font-semibold text-stone-900">
          <span className="break-words">{selectedPeriod?.name ?? ALL_TIME_LABEL}</span>
          {selectedPeriod && selectedPeriod.status !== "open" && (
            <span className="rounded border border-stone-300 bg-stone-50 px-1.5 py-px font-mono text-[9px] font-semibold tracking-wider text-stone-500 uppercase">
              {selectedPeriod.status}
            </span>
          )}
        </div>
        <div className="mt-0.5 font-mono text-[11px] text-stone-500 tabular-nums">
          {selectedPeriod
            ? `Period end ${formatPeriodDate(selectedPeriod.endDate)}`
            : "All postings to date"}
        </div>
      </div>
      {onPeriodIdChange && (
        <PeriodSelector
          idPrefix="trial-balance"
          periods={periods}
          periodsLoading={periodsLoading}
          value={periodId}
          onChange={(next) => {
            setSelectedAccountCode(null);
            onPeriodIdChange(next);
          }}
        />
      )}
    </section>
  );

  const groups = useMemo(() => {
    const lines = trialBalance?.lines ?? [];
    const byType = new Map<AccountTypeDto, TrialBalanceLineDto[]>();
    for (const line of lines) {
      const bucket = byType.get(line.accountType) ?? [];
      bucket.push(line);
      byType.set(line.accountType, bucket);
    }
    return ACCOUNT_TYPE_ORDER.filter((type) => byType.has(type)).map((type) => ({
      type,
      lines: (byType.get(type) ?? []).sort((a, b) =>
        compareAccountCodes(a.accountCode, b.accountCode),
      ),
    }));
  }, [trialBalance]);

  if (!trialBalance) {
    return (
      <div className="space-y-5">
        {periodBar}
        {error ? (
          <ErrorPanel error={error} />
        ) : (
          <div
            aria-live="polite"
            className="rounded-lg border border-stone-200 bg-white p-8 text-center text-xs text-stone-400"
          >
            {isLoading ? "Loading trial balance from kernel..." : "Trial balance unavailable."}
          </div>
        )}
      </div>
    );
  }

  const selectedLine = selectedAccountCode
    ? trialBalance.lines.find((line) => line.accountCode === selectedAccountCode)
    : undefined;
  const varianceCents = trialBalance.totalDebitCents - trialBalance.totalCreditCents;
  const activeAccountCount = trialBalance.lines.filter(
    (line) => line.debitCents !== 0 || line.creditCents !== 0,
  ).length;

  return (
    <div className="space-y-5">
      {periodBar}
      {error ? <ErrorPanel error={error} /> : null}

      <section
        aria-label="Trial balance"
        className={`overflow-hidden rounded-xl border bg-white shadow-2xs ${
          trialBalance.isBalanced ? "border-stone-200" : "border-rose-300"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <Scale className="h-3.5 w-3.5 text-stone-500" />
            <h2 className="text-xs font-semibold tracking-wider text-stone-700 uppercase">
              Trial Balance
            </h2>
            <span className="font-mono text-[10px] text-stone-400 uppercase">
              Select an account to drill into its ledger
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="font-mono text-[11px] text-stone-400 tabular-nums">
              Generated {formatDateTime(trialBalance.generatedAt)}
            </span>
            <span
              className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-[10px] font-medium ${
                trialBalance.isBalanced
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                  : "border-rose-200 bg-rose-50 text-rose-800"
              }`}
            >
              {trialBalance.isBalanced ? (
                <CheckCircle2 className="h-3 w-3" />
              ) : (
                <AlertTriangle className="h-3 w-3" />
              )}
              {trialBalance.isBalanced ? "Balanced" : "Out of Balance"}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 border-b border-stone-200/80 px-5 py-4 lg:grid-cols-4">
          <div className="rounded-lg border border-stone-200/80 bg-stone-50/70 px-3.5 py-2.5">
            <div className="text-[10px] font-semibold tracking-wider text-stone-500 uppercase">
              Total Debits
            </div>
            <div className="mt-1 font-mono text-sm font-semibold text-stone-900 tabular-nums">
              {formatMoneyCents(trialBalance.totalDebitCents)}
            </div>
          </div>
          <div className="rounded-lg border border-stone-200/80 bg-stone-50/70 px-3.5 py-2.5">
            <div className="text-[10px] font-semibold tracking-wider text-stone-500 uppercase">
              Total Credits
            </div>
            <div className="mt-1 font-mono text-sm font-semibold text-stone-900 tabular-nums">
              {formatMoneyCents(trialBalance.totalCreditCents)}
            </div>
          </div>
          <div
            className={`rounded-lg border px-3.5 py-2.5 ${
              varianceCents === 0
                ? "border-emerald-200/80 bg-emerald-50/40"
                : "border-rose-200 bg-rose-50/60"
            }`}
          >
            <div className="text-[10px] font-semibold tracking-wider text-stone-500 uppercase">
              Variance (DR − CR)
            </div>
            <div
              className={`mt-1 font-mono text-sm font-semibold tabular-nums ${
                varianceCents === 0 ? "text-emerald-800" : "text-rose-800"
              }`}
            >
              {formatMoneyCents(varianceCents)}
            </div>
          </div>
          <div className="rounded-lg border border-stone-200/80 bg-stone-50/70 px-3.5 py-2.5">
            <div className="text-[10px] font-semibold tracking-wider text-stone-500 uppercase">
              Accounts with Activity
            </div>
            <div className="mt-1 font-mono text-sm font-semibold text-stone-900 tabular-nums">
              {activeAccountCount} / {trialBalance.lines.length}
            </div>
          </div>
        </div>

        {trialBalance.lines.length === 0 ? (
          <div className="px-5 py-8 text-center text-xs text-stone-400 italic">
            The chart of accounts is empty.
          </div>
        ) : (
          <div className="relative overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <caption className="sr-only">
                Trial balance by account, grouped by account type
              </caption>
              <thead>
                <tr className="border-b border-stone-200 bg-stone-50 text-[11px] font-medium text-stone-500 uppercase">
                  <th scope="col" className="w-24 px-5 py-2.5">
                    Code
                  </th>
                  <th scope="col" className="px-3 py-2.5">
                    Account
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-right">
                    Debit
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-right">
                    Credit
                  </th>
                  <th scope="col" className="px-5 py-2.5 text-right">
                    Balance
                  </th>
                </tr>
              </thead>
              {groups.map((group) => (
                <tbody key={group.type} className="divide-y divide-stone-100">
                  <tr className="bg-stone-50/80">
                    <th
                      scope="rowgroup"
                      colSpan={5}
                      className="px-5 py-2 text-left text-[10px] font-semibold tracking-wider text-stone-500 uppercase"
                    >
                      {ACCOUNT_TYPE_LABELS[group.type]}
                    </th>
                  </tr>
                  {group.lines.map((line) => {
                    const isSelected = line.accountCode === selectedAccountCode;
                    const isIdle = line.debitCents === 0 && line.creditCents === 0;
                    return (
                      <tr
                        key={line.accountCode}
                        className={isSelected ? "bg-stone-100" : "hover:bg-stone-50/60"}
                      >
                        <td className="px-5 py-2 font-mono text-[11px] font-medium text-stone-500">
                          {line.accountCode}
                        </td>
                        <th scope="row" className="px-3 py-1.5 text-left font-normal">
                          <button
                            type="button"
                            aria-pressed={isSelected}
                            aria-controls={isSelected ? "account-ledger-panel" : undefined}
                            onClick={() =>
                              setSelectedAccountCode(isSelected ? null : line.accountCode)
                            }
                            className={`-mx-1.5 rounded px-1.5 py-0.5 text-left underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-stone-900 focus-visible:outline-none ${
                              isIdle ? "text-stone-400" : "text-stone-800"
                            } ${isSelected ? "font-semibold text-stone-900" : ""}`}
                          >
                            {line.accountName}
                            <span className="sr-only">
                              {isSelected ? " — hide ledger" : " — view ledger"}
                            </span>
                          </button>
                          {line.isContra && (
                            <span
                              title={`Contra-${line.accountType}: reduces total ${ACCOUNT_TYPE_LABELS[line.accountType].toLowerCase()}`}
                              className="ml-1.5 inline-block rounded border border-stone-300 bg-stone-50 px-1 py-px align-middle font-mono text-[9px] font-semibold tracking-wider text-stone-500 uppercase"
                            >
                              Contra
                            </span>
                          )}
                        </th>
                        <td className="px-3 py-2 text-right font-mono text-stone-700 tabular-nums">
                          {formatSideCents(line.debitCents)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-stone-700 tabular-nums">
                          {formatSideCents(line.creditCents)}
                        </td>
                        <td
                          className={`relative px-5 py-2 text-right font-mono font-semibold tabular-nums ${
                            isIdle
                              ? "text-stone-400"
                              : line.isContra
                                ? "text-stone-600"
                                : balanceToneClass(line.balanceCents)
                          }`}
                        >
                          {line.isContra ? (
                            <>
                              <span aria-hidden="true">
                                ({formatMoneyCents(line.balanceCents)})
                              </span>
                              <span className="sr-only">
                                {`${formatMoneyCents(line.balanceCents)}, reduces total ${ACCOUNT_TYPE_LABELS[line.accountType].toLowerCase()}`}
                              </span>
                            </>
                          ) : (
                            formatMoneyCents(line.balanceCents)
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              ))}
              <tfoot>
                <tr className="border-t-2 border-stone-900 bg-stone-50/70">
                  <th
                    scope="row"
                    colSpan={2}
                    className="px-5 py-3 text-left text-xs font-semibold tracking-wide text-stone-900 uppercase"
                  >
                    Totals
                  </th>
                  <td className="px-3 py-3 text-right font-mono text-sm font-bold text-stone-900 tabular-nums">
                    {formatMoneyCents(trialBalance.totalDebitCents)}
                  </td>
                  <td
                    className={`px-3 py-3 text-right font-mono text-sm font-bold tabular-nums ${
                      trialBalance.isBalanced ? "text-emerald-700" : "text-rose-700"
                    }`}
                  >
                    {formatMoneyCents(trialBalance.totalCreditCents)}
                  </td>
                  <td className="px-5 py-3 text-right font-mono text-[11px] font-semibold tabular-nums">
                    {trialBalance.isBalanced ? (
                      <span className="text-emerald-700">DR = CR</span>
                    ) : (
                      <span className="text-rose-700">Δ {formatMoneyCents(varianceCents)}</span>
                    )}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </section>

      {selectedLine && (
        <AccountLedgerPanel
          key={selectedLine.accountCode}
          line={selectedLine}
          loadAccountLedger={loadAccountLedger}
          onClose={() => setSelectedAccountCode(null)}
        />
      )}
    </div>
  );
}
