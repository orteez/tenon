import { CalendarRange, GitCompareArrows } from "lucide-react";
import { useCallback, useState } from "react";

/** Structural subset of `FiscalPeriodDto` (kept local to avoid a reports → lib dependency). */
export interface PeriodOption {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  status: "open" | "locked" | "closed";
}

/** Period header metadata returned by the kernel with period-scoped statements. */
export interface StatementPeriodDto {
  periodId: string | null;
  label: string;
  from: string | null;
  to: string | null;
}

export const ALL_TIME_LABEL = "All time";

const ALL_TIME_VALUE = "";

function readStoredPeriod(storageKey: string): string | null {
  try {
    const value = window.localStorage.getItem(storageKey);
    return value && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

function writeStoredPeriod(storageKey: string, value: string | null): void {
  try {
    if (value) window.localStorage.setItem(storageKey, value);
    else window.localStorage.removeItem(storageKey);
  } catch {
    // Storage unavailable (private mode, quota, sandbox) — selection stays in memory only.
  }
}

/**
 * Lifted period-selection state for a report, remembered in localStorage.
 * A remembered id that no longer matches a fiscal period resolves to `null` (all time).
 * While periods are still loading the remembered id is returned unvalidated.
 */
export function usePeriodSelection(
  storageKey: string,
  periods: readonly PeriodOption[] | undefined,
): [string | null, (periodId: string | null) => void] {
  const [value, setValue] = useState<string | null>(() => readStoredPeriod(storageKey));
  const update = useCallback(
    (periodId: string | null) => {
      setValue(periodId);
      writeStoredPeriod(storageKey, periodId);
    },
    [storageKey],
  );
  const effective =
    value === null || periods === undefined || periods.some((p) => p.id === value) ? value : null;
  return [effective, update];
}

/** Dates are calendar days: render in UTC so `2026-01-01` never shows as Dec 31. */
export function formatPeriodDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "2-digit",
    year: "numeric",
    timeZone: "UTC",
  });
}

export function formatPeriodRange(
  from: string | null | undefined,
  to: string | null | undefined,
): string | null {
  if (!from && !to) return null;
  return `${formatPeriodDate(from)} – ${formatPeriodDate(to)}`;
}

function periodOptionLabel(period: PeriodOption): string {
  return period.status === "open" ? period.name : `${period.name} · ${period.status}`;
}

export interface PeriodSelectorProps {
  /** Prefix for element ids, unique per page. */
  idPrefix: string;
  periods: readonly PeriodOption[] | undefined;
  periodsLoading?: boolean;
  value: string | null;
  onChange: (periodId: string | null) => void;
  /** Enables the "Compare with" select (Financial Statements only). */
  compare?: {
    value: string | null;
    onChange: (periodId: string | null) => void;
  };
}

const SELECT_CLASS =
  "min-w-0 max-w-full rounded-md border border-stone-300 bg-white py-1 pr-7 pl-2 text-xs font-medium text-stone-800 focus-visible:ring-2 focus-visible:ring-stone-900 focus-visible:outline-none disabled:cursor-not-allowed disabled:bg-stone-100 disabled:text-stone-400";

export function PeriodSelector({
  idPrefix,
  periods,
  periodsLoading = false,
  value,
  onChange,
  compare,
}: PeriodSelectorProps) {
  const list = periods ?? [];
  const periodSelectId = `${idPrefix}-period-select`;
  const compareSelectId = `${idPrefix}-compare-select`;
  const compareHintId = `${idPrefix}-compare-hint`;

  const compareOptions = list.filter((p) => p.id !== value);
  const compareHint =
    list.length < 2
      ? "Only one fiscal period exists — add another to compare."
      : value === null
        ? "Pick a fiscal period to enable comparison."
        : null;
  const compareDisabled = compareHint !== null;

  return (
    <div className="flex min-w-0 flex-wrap items-end gap-x-4 gap-y-2">
      <div className="flex min-w-0 max-w-full flex-col gap-1">
        <label
          htmlFor={periodSelectId}
          className="flex items-center gap-1.5 text-[10px] font-semibold tracking-wider text-stone-500 uppercase"
        >
          <CalendarRange aria-hidden="true" className="h-3 w-3" />
          Fiscal period
        </label>
        <select
          id={periodSelectId}
          value={value ?? ALL_TIME_VALUE}
          disabled={periodsLoading && list.length === 0}
          onChange={(e) => {
            const next = e.target.value === ALL_TIME_VALUE ? null : e.target.value;
            onChange(next);
            if (compare && (next === null || next === compare.value)) compare.onChange(null);
          }}
          className={SELECT_CLASS}
        >
          <option value={ALL_TIME_VALUE}>{ALL_TIME_LABEL}</option>
          {list.map((p) => (
            <option key={p.id} value={p.id}>
              {periodOptionLabel(p)}
            </option>
          ))}
        </select>
      </div>

      {compare && (
        <div className="flex min-w-0 max-w-full flex-col gap-1">
          <label
            htmlFor={compareSelectId}
            className="flex items-center gap-1.5 text-[10px] font-semibold tracking-wider text-stone-500 uppercase"
          >
            <GitCompareArrows aria-hidden="true" className="h-3 w-3" />
            Compare with
          </label>
          <select
            id={compareSelectId}
            value={compareDisabled ? ALL_TIME_VALUE : (compare.value ?? ALL_TIME_VALUE)}
            disabled={compareDisabled}
            aria-describedby={compareHint ? compareHintId : undefined}
            onChange={(e) =>
              compare.onChange(e.target.value === ALL_TIME_VALUE ? null : e.target.value)
            }
            className={SELECT_CLASS}
          >
            <option value={ALL_TIME_VALUE}>No comparison</option>
            {compareOptions.map((p) => (
              <option key={p.id} value={p.id}>
                {periodOptionLabel(p)}
              </option>
            ))}
          </select>
        </div>
      )}

      {compare && compareHint && (
        <p id={compareHintId} className="basis-full text-[11px] text-stone-400">
          {compareHint}
        </p>
      )}
    </div>
  );
}
