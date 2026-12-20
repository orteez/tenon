import { formatMoneyCents } from "@tenon/manifest-sdk";
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  Eye,
  Loader2,
  Send,
  ShieldAlert,
} from "lucide-react";
import { useRef, useState } from "react";
import type { PeriodOption } from "./PeriodSelector.js";

export interface ScheduleRunItemDto {
  moduleId: string;
  recordId: string;
  transitionId: string;
  /** `null` on dry runs (nothing is written). */
  journalEntryId: string | null;
  amountCents: number;
  /** True when this installment is the last one and completes the schedule. */
  completed: boolean;
}

export type ScheduleSkipReason =
  | "already_posted_for_period"
  | "schedule_complete"
  | "not_started"
  | "period_locked"
  | "forbidden"
  | "error";

export interface ScheduleSkipDto {
  moduleId: string;
  recordId: string;
  transitionId: string;
  reason: ScheduleSkipReason;
  message?: string;
}

export interface ScheduleRunResultDto {
  periodId: string;
  dryRun: boolean;
  executed: ScheduleRunItemDto[];
  skipped: ScheduleSkipDto[];
}

/** Structural subset of a module manifest used for human-readable labels. */
export interface ScheduleModuleInfo {
  id: string;
  name: string;
  transitions: ReadonlyArray<{ id: string; label: string }>;
}

export interface SchedulesPanelProps {
  periods: readonly PeriodOption[] | undefined;
  /** Period preselected when the user has not picked one (e.g. the current month). */
  defaultPeriodId: string | null;
  /** Stable id of the acting persona; results computed for another persona are discarded. */
  actorKey: string;
  /** Human label of the acting persona, e.g. "Finance Manager (finance_manager)". */
  actorLabel: string;
  modules?: readonly ScheduleModuleInfo[];
  onRun: (periodId: string, dryRun: boolean) => Promise<ScheduleRunResultDto>;
  /** Called after a real (non-dry) run so the host can refresh ledger-derived queries. */
  onPosted?: (result: ScheduleRunResultDto) => Promise<void> | void;
}

interface RunSnapshot {
  actorKey: string;
  periodId: string;
  result: ScheduleRunResultDto;
}

type Stage = "preview" | "post";

const SKIP_LABELS: Record<ScheduleSkipReason, string> = {
  already_posted_for_period: "Already posted",
  schedule_complete: "Schedule complete",
  not_started: "Not started",
  period_locked: "Period locked",
  forbidden: "Not permitted",
  error: "Error",
};

const SKIP_TONES: Record<ScheduleSkipReason, string> = {
  already_posted_for_period: "border-stone-200 bg-stone-50 text-stone-600",
  schedule_complete: "border-emerald-200 bg-emerald-50 text-emerald-700",
  not_started: "border-sky-200 bg-sky-50 text-sky-700",
  period_locked: "border-amber-200 bg-amber-50 text-amber-800",
  forbidden: "border-rose-200 bg-rose-50 text-rose-700",
  error: "border-rose-200 bg-rose-50 text-rose-700",
};

const SELECT_CLASS =
  "min-w-0 max-w-full rounded-md border border-stone-300 bg-white py-1 pr-7 pl-2 text-xs font-medium text-stone-800 focus-visible:ring-2 focus-visible:ring-stone-900 focus-visible:outline-none disabled:cursor-not-allowed disabled:bg-stone-100 disabled:text-stone-400";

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
  const title =
    status === 403 || code === "RBAC_FORBIDDEN"
      ? "Not permitted for this role"
      : status === 404
        ? "Fiscal period not found"
        : status === 423
          ? "Fiscal period locked"
          : "Schedule run failed";
  return { title, detail: code ? `[${code}] ${message}` : message };
}

function pluralize(count: number, noun: string, plural = `${noun}s`): string {
  return `${count} ${count === 1 ? noun : plural}`;
}

function sumCents(items: readonly ScheduleRunItemDto[]): number {
  return items.reduce((total, item) => total + item.amountCents, 0);
}

function periodLabel(period: PeriodOption): string {
  return period.status === "open" ? period.name : `${period.name} · ${period.status}`;
}

/**
 * "Run schedules" control: pick a fiscal period, dry-run the monthly straight-line installments
 * (amortization, revenue recognition, depreciation) every module would post, then post them for
 * real behind an inline confirmation. RBAC/lock outcomes are reported inline, never via dialogs.
 */
export function SchedulesPanel({
  periods,
  defaultPeriodId,
  actorKey,
  actorLabel,
  modules,
  onRun,
  onPosted,
}: SchedulesPanelProps) {
  const [open, setOpen] = useState(false);
  const [pickedPeriodId, setPickedPeriodId] = useState<string | null>(null);
  const [preview, setPreview] = useState<RunSnapshot | null>(null);
  const [posted, setPosted] = useState<RunSnapshot | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState<Stage | null>(null);
  const [failure, setFailure] = useState<{ stage: Stage; error: unknown } | null>(null);
  const requestSeq = useRef(0);

  const list = periods ?? [];
  const periodId =
    (pickedPeriodId && list.some((p) => p.id === pickedPeriodId) ? pickedPeriodId : null) ??
    (defaultPeriodId && list.some((p) => p.id === defaultPeriodId) ? defaultPeriodId : null) ??
    list.find((p) => p.status === "open")?.id ??
    list[0]?.id ??
    null;
  const period = list.find((p) => p.id === periodId);

  // Results only apply to the persona + period they were computed for.
  const matches = (snap: RunSnapshot | null): snap is RunSnapshot =>
    snap !== null && snap.actorKey === actorKey && snap.periodId === periodId;
  const activePreview = matches(preview) ? preview : null;
  const activePosted = matches(posted) ? posted : null;

  const moduleName = (moduleId: string) =>
    modules?.find((m) => m.id === moduleId)?.name ?? moduleId;
  const transitionName = (moduleId: string, transitionId: string) =>
    modules?.find((m) => m.id === moduleId)?.transitions.find((t) => t.id === transitionId)
      ?.label ?? transitionId;

  const run = async (stage: Stage) => {
    if (!periodId) return;
    const seq = ++requestSeq.current;
    setPending(stage);
    setFailure(null);
    try {
      const result = await onRun(periodId, stage === "preview");
      if (seq !== requestSeq.current) return;
      const snap = { actorKey, periodId, result };
      if (stage === "preview") {
        setPreview(snap);
        setPosted(null);
      } else {
        setPosted(snap);
        setPreview(null);
        setConfirming(false);
        await onPosted?.(result);
      }
    } catch (error) {
      if (seq !== requestSeq.current) return;
      setFailure({ stage, error });
      setConfirming(false);
    } finally {
      if (seq === requestSeq.current) setPending(null);
    }
  };

  const resetFor = (nextPeriodId: string | null) => {
    requestSeq.current++;
    setPending(null);
    setPickedPeriodId(nextPeriodId);
    setConfirming(false);
    setFailure(null);
  };

  const executable = activePreview?.result.executed ?? [];
  const executableCount = executable.length;
  const forbiddenCount =
    (activePreview ?? activePosted)?.result.skipped.filter((s) => s.reason === "forbidden")
      .length ?? 0;
  const busy = pending !== null;

  return (
    <section
      aria-labelledby="schedules-panel-title"
      className="min-w-0 rounded-xl border border-stone-200 bg-white shadow-2xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
        <div className="flex min-w-0 items-start gap-2.5">
          <CalendarClock aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-stone-500" />
          <div className="min-w-0">
            <h2 id="schedules-panel-title" className="text-sm font-semibold text-stone-900">
              Scheduled installments
            </h2>
            <p className="text-[11px] text-stone-500">
              Monthly straight-line amortization, revenue recognition &amp; depreciation.
            </p>
          </div>
        </div>
        <button
          id="schedules-toggle"
          type="button"
          aria-expanded={open}
          aria-controls="schedules-panel-body"
          onClick={() => setOpen((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-md border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-medium text-stone-800 transition-colors hover:bg-stone-50 focus-visible:ring-2 focus-visible:ring-stone-900 focus-visible:outline-none"
        >
          Run schedules
          <ChevronDown
            aria-hidden="true"
            className={`h-3.5 w-3.5 transition-transform ${open ? "rotate-180" : ""}`}
          />
        </button>
      </div>

      {open && (
        <div id="schedules-panel-body" className="space-y-4 border-t border-stone-100 px-5 py-4">
          <div className="flex min-w-0 flex-wrap items-end gap-x-4 gap-y-3">
            <div className="flex min-w-0 max-w-full flex-col gap-1">
              <label
                htmlFor="schedules-period-select"
                className="text-[10px] font-semibold tracking-wider text-stone-500 uppercase"
              >
                Post into period
              </label>
              <select
                id="schedules-period-select"
                value={periodId ?? ""}
                disabled={list.length === 0 || busy}
                onChange={(e) => resetFor(e.target.value || null)}
                className={SELECT_CLASS}
              >
                {list.length === 0 && <option value="">No fiscal periods</option>}
                {list.map((p) => (
                  <option key={p.id} value={p.id}>
                    {periodLabel(p)}
                  </option>
                ))}
              </select>
            </div>
            <button
              id="schedules-preview-btn"
              type="button"
              disabled={!periodId || busy}
              onClick={() => run("preview")}
              className="inline-flex items-center gap-1.5 rounded-md border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-medium text-stone-800 hover:bg-stone-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {pending === "preview" ? (
                <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Eye aria-hidden="true" className="h-3.5 w-3.5" />
              )}
              Preview (dry run)
            </button>
            <p className="min-w-0 basis-full text-[11px] break-words text-stone-500 sm:basis-auto">
              Acting as <span className="font-medium text-stone-700">{actorLabel}</span>
              {period && period.status !== "open" && (
                <span className="text-amber-700">
                  {" "}
                  · {period.name} is {period.status}
                </span>
              )}
            </p>
          </div>

          {failure && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800"
            >
              <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div className="min-w-0">
                <div className="font-semibold">
                  {failure.stage === "preview" ? "Dry run: " : "Posting: "}
                  {describeError(failure.error).title}
                </div>
                <div className="mt-0.5 font-mono text-[11px] break-words">
                  {describeError(failure.error).detail}
                </div>
              </div>
            </div>
          )}

          {forbiddenCount > 0 && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800"
            >
              <ShieldAlert aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 break-words">
                {`${actorLabel} lacks the role for ${pluralize(forbiddenCount, "scheduled transition")}. Switch persona (e.g. Finance Manager or Accountant) to post them.`}
              </span>
            </div>
          )}

          {activePosted && (
            <output className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">
              <CheckCircle2 aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 break-words">
                {activePosted.result.executed.length > 0
                  ? `Posted ${pluralize(activePosted.result.executed.length, "installment")} (${formatMoneyCents(sumCents(activePosted.result.executed))}) into ${period?.name ?? activePosted.periodId}${
                      activePosted.result.executed.some((i) => i.completed)
                        ? `; ${pluralize(activePosted.result.executed.filter((i) => i.completed).length, "schedule")} completed`
                        : ""
                    }. Statements and the trial balance are refreshed.`
                  : `Nothing was posted into ${period?.name ?? activePosted.periodId}.`}
              </span>
            </output>
          )}

          {(activePreview ?? activePosted) && (
            <RunResultTables
              result={(activePreview ?? activePosted)?.result as ScheduleRunResultDto}
              moduleName={moduleName}
              transitionName={transitionName}
            />
          )}

          {activePreview &&
            (executableCount === 0 ? (
              <p className="text-[11px] text-stone-500">
                Nothing to post for {period?.name ?? periodId}.
              </p>
            ) : confirming ? (
              <fieldset
                aria-label="Confirm posting"
                className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs"
              >
                <span className="min-w-0 basis-full font-medium break-words text-amber-900 sm:basis-auto">
                  {`Post ${pluralize(executableCount, "journal entry", "journal entries")} totalling ${formatMoneyCents(sumCents(executable))} dated ${period?.name ?? periodId} period end?`}
                </span>
                <button
                  id="schedules-post-confirm"
                  type="button"
                  disabled={busy}
                  onClick={() => run("post")}
                  className="inline-flex items-center gap-1.5 rounded-md bg-stone-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-stone-800 disabled:opacity-50"
                >
                  {pending === "post" && (
                    <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
                  )}
                  Confirm post
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirming(false)}
                  className="rounded-md border border-stone-300 bg-white px-2.5 py-1 text-[11px] text-stone-600 hover:bg-stone-100 disabled:opacity-50"
                >
                  Cancel
                </button>
              </fieldset>
            ) : (
              <button
                id="schedules-post-btn"
                type="button"
                disabled={busy}
                onClick={() => setConfirming(true)}
                className="inline-flex items-center gap-1.5 rounded-md bg-stone-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-stone-800 disabled:opacity-50"
              >
                <Send aria-hidden="true" className="h-3.5 w-3.5" />
                {`Post ${pluralize(executableCount, "installment")}`}
              </button>
            ))}
        </div>
      )}
    </section>
  );
}

function RunResultTables({
  result,
  moduleName,
  transitionName,
}: {
  result: ScheduleRunResultDto;
  moduleName: (moduleId: string) => string;
  transitionName: (moduleId: string, transitionId: string) => string;
}) {
  const total = sumCents(result.executed);
  return (
    <div className="space-y-3">
      {result.executed.length > 0 && (
        <div className="relative min-w-0 overflow-x-auto rounded-lg border border-stone-200">
          <table className="w-full min-w-[560px] text-left text-xs">
            <caption className="sr-only">
              {result.dryRun ? "Installments that would post" : "Installments posted"}
            </caption>
            <thead className="bg-stone-50 text-[10px] tracking-wider text-stone-500 uppercase">
              <tr>
                <th scope="col" className="px-3 py-2 font-semibold">
                  Module
                </th>
                <th scope="col" className="px-3 py-2 font-semibold">
                  Record
                </th>
                <th scope="col" className="px-3 py-2 font-semibold">
                  Transition
                </th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">
                  Amount
                </th>
                <th scope="col" className="px-3 py-2 font-semibold">
                  Completes?
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {result.executed.map((item) => (
                <tr key={`${item.moduleId}:${item.recordId}:${item.transitionId}`}>
                  <td className="px-3 py-2 text-stone-800">{moduleName(item.moduleId)}</td>
                  <td className="px-3 py-2 font-mono text-[11px] text-stone-600">
                    {item.recordId}
                  </td>
                  <td className="px-3 py-2 text-stone-700">
                    {transitionName(item.moduleId, item.transitionId)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-stone-900 tabular-nums">
                    {formatMoneyCents(item.amountCents)}
                  </td>
                  <td className="px-3 py-2">
                    {item.completed ? (
                      <span className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-px text-[10px] font-semibold text-emerald-700">
                        Final
                      </span>
                    ) : (
                      <span className="text-[11px] text-stone-400">No</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t border-stone-200 bg-stone-50">
              <tr>
                <th scope="row" colSpan={3} className="px-3 py-2 font-semibold text-stone-700">
                  {result.dryRun ? "Would post" : "Posted"}
                </th>
                <td className="px-3 py-2 text-right font-mono font-semibold text-stone-900 tabular-nums">
                  {formatMoneyCents(total)}
                </td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {result.skipped.length > 0 && (
        <div className="min-w-0">
          <h3 className="mb-1.5 text-[10px] font-semibold tracking-wider text-stone-500 uppercase">
            Skipped ({result.skipped.length})
          </h3>
          <ul className="divide-y divide-stone-100 rounded-lg border border-stone-200">
            {result.skipped.map((skip) => (
              <li
                key={`${skip.moduleId}:${skip.recordId}:${skip.transitionId}`}
                className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-1 px-3 py-2 text-xs"
              >
                <span
                  className={`shrink-0 rounded border px-1.5 py-px text-[10px] font-semibold ${SKIP_TONES[skip.reason]}`}
                >
                  {SKIP_LABELS[skip.reason]}
                </span>
                <span className="min-w-0 text-stone-800">
                  {moduleName(skip.moduleId)}{" "}
                  <span className="font-mono text-[11px] text-stone-500">{skip.recordId}</span>
                  <span className="text-stone-500">
                    {" · "}
                    {transitionName(skip.moduleId, skip.transitionId)}
                  </span>
                </span>
                {skip.message && (
                  <span className="min-w-0 basis-full text-[11px] break-words text-stone-500">
                    {skip.message}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {result.executed.length === 0 && result.skipped.length === 0 && (
        <p className="text-[11px] text-stone-500">
          No module has an active monthly schedule for this period.
        </p>
      )}
    </div>
  );
}
