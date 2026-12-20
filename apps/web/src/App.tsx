import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type LineItemRow,
  type ModuleManifest,
  type RecordData,
  type RecordLines,
  formatMoneyCents,
} from "@tenon/manifest-sdk";
import {
  Activity,
  BookOpen,
  Boxes,
  CheckCircle2,
  Code2,
  FileSpreadsheet,
  FlaskConical,
  ListTree,
  Lock,
  LockOpen,
  Menu,
  RotateCcw,
  Shield,
  UserCheck,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  type ActorIdentity,
  ApiError,
  closePeriodApi,
  createModuleRecord,
  dispatchOutboxApi,
  fetchAccountLedger,
  fetchComparativeStatements,
  fetchFinancialStatements,
  fetchJournalEntries,
  fetchModuleRecords,
  fetchModules,
  fetchOutboxEvents,
  fetchPeriods,
  fetchRecordDetail,
  fetchTrialBalance,
  reverseJournalEntryApi,
  runSchedules,
  triggerTransition,
  updateModuleRecord,
  updatePeriodStatus,
} from "./lib/api.js";
import { CollectionView, MetricStrip, RecordDetail } from "./primitives/index.js";
import {
  ACCOUNT_LEDGER_QUERY_KEY,
  type FinancialStatementsDto,
  FinancialStatementsView,
  type OutboxEventDto,
  OutboxMonitorView,
  SchedulesPanel,
  TrialBalanceView,
  usePeriodSelection,
} from "./reports/index.js";
import { FactoryStudio } from "./studio/index.js";

type ShellView =
  | "module"
  | "ledger"
  | "statements"
  | "trial-balance"
  | "outbox"
  | "manifest"
  | "studio";

function buildActorsFromManifest(manifest: ModuleManifest | undefined): ActorIdentity[] {
  if (!manifest) {
    return [
      {
        id: "actor_admin",
        name: "System Admin",
        title: "Bootstrap",
        roles: ["finance_manager"],
      },
    ];
  }
  const roleActors: ActorIdentity[] = manifest.roles.map((r) => ({
    id: `actor_${r.id}`,
    name: r.label,
    title: `${r.permissions.join(", ")}`,
    roles: [r.id],
  }));
  // Sort finance_manager / broadest permission role first for smooth default walkthrough
  roleActors.sort((a, b) => b.title.length - a.title.length);
  roleActors.push({
    id: "actor_guest",
    name: "Unauthorized Guest",
    title: "Tests Kernel RBAC (0 perms)",
    roles: ["guest"],
  });
  return roleActors;
}

export function App() {
  const queryClient = useQueryClient();
  const [activeView, setActiveView] = useState<ShellView>("module");
  const [isNavOpen, setIsNavOpen] = useState(false);
  const [selectedModuleId, setSelectedModuleId] = useState<string | null>(null);
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null);
  const [selectedActorId, setSelectedActorId] = useState<string>("actor_finance_manager");
  const [kernelError, setKernelError] = useState<string | null>(null);

  const bootstrapActor: ActorIdentity = {
    id: "actor_shell",
    name: "Shell",
    title: "Shell",
    roles: ["finance_manager"],
  };

  const modulesQuery = useQuery({
    queryKey: ["modules"],
    queryFn: () => fetchModules(bootstrapActor),
  });

  const manifests = modulesQuery.data ?? [];
  const activeManifest = useMemo(
    () => manifests.find((m) => m.id === selectedModuleId) ?? manifests[0],
    [manifests, selectedModuleId],
  );

  useEffect(() => {
    if (!selectedModuleId && manifests[0]) {
      setSelectedModuleId(manifests[0].id);
    }
  }, [manifests, selectedModuleId]);

  const actors = useMemo(() => buildActorsFromManifest(activeManifest), [activeManifest]);
  const activeActor = useMemo(
    () => actors.find((a) => a.id === selectedActorId) ?? actors[0] ?? bootstrapActor,
    [actors, selectedActorId],
  );

  const recordsQuery = useQuery({
    queryKey: ["records", activeManifest?.id, activeActor.id],
    enabled: Boolean(activeManifest),
    queryFn: () => {
      if (!activeManifest) return Promise.resolve([]);
      return fetchModuleRecords(activeManifest.id, activeActor);
    },
  });

  const detailQuery = useQuery({
    queryKey: ["record-detail", activeManifest?.id, selectedRecordId],
    enabled: Boolean(activeManifest && selectedRecordId),
    queryFn: () => {
      if (!activeManifest || !selectedRecordId) {
        throw new Error("Missing selection");
      }
      return fetchRecordDetail(activeManifest.id, selectedRecordId, activeActor);
    },
  });

  // All-time trial balance (header + ledger metrics). Period-scoped variants live under the
  // same "trial-balance" prefix so `invalidateAll` refreshes them too.
  const trialBalanceQuery = useQuery({
    queryKey: ["trial-balance"],
    queryFn: () => fetchTrialBalance(bootstrapActor),
  });

  const periodsQuery = useQuery({
    queryKey: ["periods"],
    queryFn: () => fetchPeriods(bootstrapActor),
  });
  const periodsSettled = periodsQuery.isFetched;

  const [statementsPeriodId, setStatementsPeriodId] = usePeriodSelection(
    "tenon.statements.periodId",
    periodsQuery.data,
  );
  const [comparePeriodId, setComparePeriodId] = usePeriodSelection(
    "tenon.statements.comparePeriodId",
    periodsQuery.data,
  );
  const [trialBalancePeriodId, setTrialBalancePeriodId] = usePeriodSelection(
    "tenon.trialBalance.periodId",
    periodsQuery.data,
  );
  const activeComparePeriodId =
    statementsPeriodId !== null && comparePeriodId !== statementsPeriodId ? comparePeriodId : null;

  const periodTrialBalanceQuery = useQuery({
    queryKey: ["trial-balance", "period", trialBalancePeriodId],
    enabled: activeView === "trial-balance" && periodsSettled && trialBalancePeriodId !== null,
    queryFn: () => fetchTrialBalance(bootstrapActor, trialBalancePeriodId),
  });
  const viewTrialBalanceQuery =
    trialBalancePeriodId !== null ? periodTrialBalanceQuery : trialBalanceQuery;

  const journalEntriesQuery = useQuery({
    queryKey: ["journal-entries"],
    enabled: activeView === "ledger",
    queryFn: () => fetchJournalEntries(bootstrapActor),
  });

  const statementsQuery = useQuery({
    queryKey: ["financial-statements", statementsPeriodId ?? "all"],
    enabled: activeView === "statements" && periodsSettled,
    queryFn: () =>
      fetchFinancialStatements<FinancialStatementsDto>(bootstrapActor, statementsPeriodId),
  });

  const comparativeStatementsQuery = useQuery({
    queryKey: ["financial-statements", "compare", statementsPeriodId, activeComparePeriodId],
    enabled:
      activeView === "statements" && statementsPeriodId !== null && activeComparePeriodId !== null,
    retry: false,
    queryFn: () => {
      if (!statementsPeriodId || !activeComparePeriodId) throw new Error("Missing periods");
      return fetchComparativeStatements<FinancialStatementsDto>(
        [statementsPeriodId, activeComparePeriodId],
        bootstrapActor,
      );
    },
  });

  const outboxQuery = useQuery({
    queryKey: ["outbox-events"],
    enabled: activeView === "outbox",
    queryFn: () => fetchOutboxEvents<OutboxEventDto>(bootstrapActor),
  });

  // Header lock/close controls act on the fiscal period containing today (monthly calendar),
  // falling back to the latest period when today is outside every period.
  const primaryPeriod = useMemo(() => {
    const list = periodsQuery.data ?? [];
    const now = Date.now();
    return (
      list.find(
        (p) => new Date(p.startDate).getTime() <= now && now <= new Date(p.endDate).getTime(),
      ) ?? list[0]
    );
  }, [periodsQuery.data]);
  const statementsPeriod = periodsQuery.data?.find((p) => p.id === statementsPeriodId);
  const schedulesDefaultPeriodId =
    statementsPeriod?.status === "open" ? statementsPeriod.id : (primaryPeriod?.id ?? null);

  const invalidateAll = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["records"] }),
      queryClient.invalidateQueries({ queryKey: ["record-detail"] }),
      queryClient.invalidateQueries({ queryKey: ["trial-balance"] }),
      queryClient.invalidateQueries({ queryKey: ["journal-entries"] }),
      queryClient.invalidateQueries({ queryKey: ["financial-statements"] }),
      queryClient.invalidateQueries({ queryKey: [ACCOUNT_LEDGER_QUERY_KEY] }),
      queryClient.invalidateQueries({ queryKey: ["outbox-events"] }),
      queryClient.invalidateQueries({ queryKey: ["periods"] }),
    ]);
  };

  const createMutation = useMutation({
    mutationFn: async (payload: { data: RecordData; lines: RecordLines }) => {
      if (!activeManifest) throw new Error("No active module");
      return createModuleRecord(activeManifest.id, payload, activeActor);
    },
    onSuccess: async (res) => {
      setKernelError(null);
      await invalidateAll();
      setSelectedRecordId(res.record.id);
    },
    onError: (err) => {
      setKernelError(err instanceof ApiError ? `[${err.code}] ${err.message}` : String(err));
    },
  });

  const updateMutation = useMutation({
    mutationFn: async (payload: {
      data?: Partial<RecordData>;
      lines?: RecordLines;
      expectedVersion?: number;
    }) => {
      if (!activeManifest || !selectedRecordId) throw new Error("No record selected");
      return updateModuleRecord(activeManifest.id, selectedRecordId, payload, activeActor);
    },
    onSuccess: async () => {
      setKernelError(null);
      await invalidateAll();
    },
    onError: (err) => {
      setKernelError(err instanceof ApiError ? `[${err.code}] ${err.message}` : String(err));
    },
  });

  const transitionMutation = useMutation({
    mutationFn: async (input: { transitionId: string; reason?: string }) => {
      if (!activeManifest || !selectedRecordId) throw new Error("No record selected");
      return triggerTransition(
        activeManifest.id,
        selectedRecordId,
        input.transitionId,
        {
          reason: input.reason,
          expectedVersion: detailQuery.data?.record.version,
        },
        activeActor,
      );
    },
    onSuccess: async () => {
      setKernelError(null);
      await invalidateAll();
    },
    onError: (err) => {
      setKernelError(err instanceof ApiError ? `[${err.code}] ${err.message}` : String(err));
    },
  });

  const [dispatchNotice, setDispatchNotice] = useState<string | null>(null);
  const [reversingEntryId, setReversingEntryId] = useState<string | null>(null);
  const [reversalReason, setReversalReason] = useState("");
  const [ledgerNotice, setLedgerNotice] = useState<string | null>(null);

  const [confirmClosePeriod, setConfirmClosePeriod] = useState(false);

  const periodMutation = useMutation({
    mutationFn: async (nextStatus: "open" | "locked") => {
      if (!primaryPeriod) throw new Error("No fiscal period");
      return updatePeriodStatus(primaryPeriod.id, nextStatus, activeActor);
    },
    onSuccess: async () => {
      setKernelError(null);
      await invalidateAll();
    },
  });

  const closePeriodMutation = useMutation({
    mutationFn: async () => {
      if (!primaryPeriod) throw new Error("No fiscal period");
      return closePeriodApi(primaryPeriod.id, "Permanent period-end close from shell", activeActor);
    },
    onSuccess: async () => {
      setConfirmClosePeriod(false);
      setKernelError(null);
      await invalidateAll();
    },
    onError: (err) => {
      setConfirmClosePeriod(false);
      setKernelError(err instanceof ApiError ? `[${err.code}] ${err.message}` : String(err));
    },
  });

  const dispatchOutboxMutation = useMutation({
    mutationFn: async () => dispatchOutboxApi(activeActor),
    onSuccess: async (res) => {
      setDispatchNotice(
        `Dispatched ${res.dispatched} event${res.dispatched === 1 ? "" : "s"} (${res.failed} failed, ${res.scanned} scanned).`,
      );
      await invalidateAll();
    },
    onError: (err) => {
      setDispatchNotice(err instanceof ApiError ? `[${err.code}] ${err.message}` : String(err));
    },
  });

  const reverseEntryMutation = useMutation({
    mutationFn: async (input: { entryId: string; reason: string }) =>
      reverseJournalEntryApi(input.entryId, input.reason, activeActor),
    onSuccess: async () => {
      setReversingEntryId(null);
      setReversalReason("");
      setLedgerNotice(null);
      await invalidateAll();
    },
    onError: (err) => {
      setLedgerNotice(err instanceof ApiError ? `[${err.code}] ${err.message}` : String(err));
    },
  });

  const isBusy =
    createMutation.isPending || updateMutation.isPending || transitionMutation.isPending;

  const tb = trialBalanceQuery.data;

  // Close the mobile navigation drawer whenever the user navigates.
  // biome-ignore lint/correctness/useExhaustiveDependencies: navigation changes are the trigger
  useEffect(() => {
    setIsNavOpen(false);
  }, [activeView, selectedModuleId, selectedRecordId]);

  useEffect(() => {
    if (!isNavOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsNavOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isNavOpen]);

  return (
    <div className="flex min-h-screen bg-[#f8f7f4] text-stone-900">
      {/* Mobile navigation backdrop */}
      {isNavOpen && (
        <button
          type="button"
          aria-label="Close navigation"
          onClick={() => setIsNavOpen(false)}
          className="fixed inset-0 z-30 bg-stone-900/30 lg:hidden"
        />
      )}

      {/* Left Navigation Rail (off-canvas drawer below lg) */}
      <aside
        id="shell-navigation"
        className={`fixed inset-y-0 left-0 z-40 flex w-64 shrink-0 flex-col overflow-y-auto border-r border-stone-200/90 bg-white transition-transform duration-200 lg:sticky lg:top-0 lg:h-screen lg:translate-x-0 ${
          isNavOpen ? "translate-x-0 shadow-xl" : "-translate-x-full"
        }`}
      >
        <div className="flex items-center justify-between border-b border-stone-200 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-md bg-stone-900 font-mono text-xs font-bold text-white">
              T
            </div>
            <div>
              <div className="text-sm font-semibold tracking-tight text-stone-900">tenon</div>
              <div className="font-mono text-[10px] text-stone-400">IMMUTABLE KERNEL SHELL</div>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close navigation"
            onClick={() => setIsNavOpen(false)}
            className="rounded-md p-1.5 text-stone-500 hover:bg-stone-100 lg:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="flex-1 space-y-6 p-3" aria-label="Workspace navigation">
          <div>
            <div className="px-2.5 pb-1.5 text-[10px] font-semibold tracking-wider text-stone-400 uppercase">
              Manifest Modules
            </div>
            <div className="space-y-0.5">
              {manifests.map((m) => {
                const isActive = activeView === "module" && activeManifest?.id === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setSelectedModuleId(m.id);
                      setSelectedRecordId(null);
                      setActiveView("module");
                      setKernelError(null);
                    }}
                    className={`flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                      isActive ? "bg-stone-900 text-white" : "text-stone-700 hover:bg-stone-100"
                    }`}
                  >
                    <span className="inline-flex items-center gap-2">
                      <Boxes className="h-3.5 w-3.5 opacity-80" />
                      {m.name}
                    </span>
                    <span
                      className={`font-mono text-[10px] ${
                        isActive ? "text-stone-300" : "text-stone-400"
                      }`}
                    >
                      v{m.version}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div className="px-2.5 pb-1.5 text-[10px] font-semibold tracking-wider text-stone-400 uppercase">
              Kernel Core
            </div>
            <div className="space-y-0.5">
              <button
                id="nav-general-ledger"
                type="button"
                onClick={() => setActiveView("ledger")}
                className={`flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                  activeView === "ledger"
                    ? "bg-stone-900 text-white"
                    : "text-stone-700 hover:bg-stone-100"
                }`}
              >
                <BookOpen className="h-3.5 w-3.5 opacity-80" />
                General Ledger
              </button>
              <button
                id="nav-financial-statements"
                type="button"
                onClick={() => setActiveView("statements")}
                className={`flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                  activeView === "statements"
                    ? "bg-stone-900 text-white"
                    : "text-stone-700 hover:bg-stone-100"
                }`}
              >
                <FileSpreadsheet className="h-3.5 w-3.5 opacity-80" />
                Financial Statements
              </button>
              <button
                id="nav-trial-balance"
                type="button"
                onClick={() => setActiveView("trial-balance")}
                className={`flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                  activeView === "trial-balance"
                    ? "bg-stone-900 text-white"
                    : "text-stone-700 hover:bg-stone-100"
                }`}
              >
                <ListTree className="h-3.5 w-3.5 opacity-80" />
                Trial Balance &amp; GL
              </button>
              <button
                id="nav-outbox-events"
                type="button"
                onClick={() => setActiveView("outbox")}
                className={`flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                  activeView === "outbox"
                    ? "bg-stone-900 text-white"
                    : "text-stone-700 hover:bg-stone-100"
                }`}
              >
                <Activity className="h-3.5 w-3.5 opacity-80" />
                Outbox Events
              </button>
              <button
                id="nav-manifest-contract"
                type="button"
                onClick={() => setActiveView("manifest")}
                className={`flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                  activeView === "manifest"
                    ? "bg-stone-900 text-white"
                    : "text-stone-700 hover:bg-stone-100"
                }`}
              >
                <Code2 className="h-3.5 w-3.5 opacity-80" />
                Manifest Contract
              </button>
              <button
                id="nav-factory-studio"
                type="button"
                onClick={() => setActiveView("studio")}
                className={`flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                  activeView === "studio"
                    ? "bg-stone-900 text-white"
                    : "text-stone-700 hover:bg-stone-100"
                }`}
              >
                <FlaskConical className="h-3.5 w-3.5 opacity-80" />
                Factory Studio
              </button>
            </div>
          </div>
        </nav>

        {/* Live Kernel Invariant Proof Footer */}
        <div className="border-t border-stone-200 bg-stone-50/70 p-3.5">
          <div className="flex items-center justify-between text-[11px] font-medium text-stone-700">
            <span className="inline-flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
              GL Invariant
            </span>
            <span className="font-mono text-[10px] font-semibold text-emerald-700">
              {tb?.isBalanced ? "DR === CR" : "CHECKING"}
            </span>
          </div>
          {tb && (
            <div className="mt-1.5 flex items-center justify-between font-mono text-[11px] text-stone-500 tabular-nums">
              <span>DR {formatMoneyCents(tb.totalDebitCents)}</span>
              <span>CR {formatMoneyCents(tb.totalCreditCents)}</span>
            </div>
          )}
        </div>
      </aside>

      {/* Main Workspace */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Kernel Control Bar */}
        <header className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b border-stone-200/90 bg-white/95 px-4 py-3 backdrop-blur-xs sm:px-6">
          <button
            type="button"
            aria-label="Open navigation"
            aria-controls="shell-navigation"
            aria-expanded={isNavOpen}
            onClick={() => setIsNavOpen(true)}
            className="-ml-1 rounded-md border border-stone-200 p-1.5 text-stone-700 hover:bg-stone-100 lg:hidden"
          >
            <Menu className="h-4 w-4" />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-sm font-semibold tracking-tight text-stone-900">
              {activeView === "ledger"
                ? "Double-Entry General Ledger"
                : activeView === "statements"
                  ? "Financial Statements"
                  : activeView === "trial-balance"
                    ? "Trial Balance & General Ledger"
                    : activeView === "outbox"
                      ? "Transactional Outbox"
                      : activeView === "studio"
                        ? "Factory Studio"
                        : activeView === "manifest"
                          ? `${activeManifest?.name ?? "Module"} — Manifest Contract`
                          : (activeManifest?.surfaces.web.collection.title ?? "Loading...")}
            </h1>
            <p className="truncate text-xs text-stone-500">
              {activeView === "ledger"
                ? "Immutable kernel trial balance and balanced journal entries across all modules"
                : activeView === "statements"
                  ? "Live P&L, Balance Sheet, and Direct-Method Cash Flow Statement"
                  : activeView === "trial-balance"
                    ? "Per-account debit/credit totals with drill-down into every posted journal line"
                    : activeView === "outbox"
                      ? "Atomic pg-boss transition events written inside every kernel state-machine transaction"
                      : activeView === "studio"
                        ? "Live ModuleManifest validation, GL blueprint, and primitive sandbox"
                        : activeView === "manifest"
                          ? "Zero custom UI screens — every table, form, state button, and GL hook is derived from this schema"
                          : activeManifest?.surfaces.web.collection.subtitle}
            </p>
          </div>

          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
            {/* Fiscal Period Lock Toggle + Close Period Control */}
            {primaryPeriod && (
              <div className="flex items-center gap-1.5">
                <button
                  id="period-lock-toggle"
                  type="button"
                  disabled={periodMutation.isPending || primaryPeriod.status === "closed"}
                  onClick={() =>
                    periodMutation.mutate(primaryPeriod.status === "open" ? "locked" : "open")
                  }
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-75 ${
                    primaryPeriod.status === "open"
                      ? "border-stone-200 bg-white text-stone-700 hover:bg-stone-50"
                      : primaryPeriod.status === "closed"
                        ? "border-stone-300 bg-stone-100 text-stone-700"
                        : "border-rose-300 bg-rose-50 text-rose-800 hover:bg-rose-100"
                  }`}
                  title={
                    primaryPeriod.status === "closed"
                      ? "Fiscal period is permanently closed and sealed"
                      : "Toggle fiscal period lock to test kernel PERIOD_LOCKED protection on GL transitions"
                  }
                >
                  {primaryPeriod.status === "open" ? (
                    <LockOpen className="h-3.5 w-3.5 text-emerald-600" />
                  ) : primaryPeriod.status === "closed" ? (
                    <Lock className="h-3.5 w-3.5 text-stone-600" />
                  ) : (
                    <Lock className="h-3.5 w-3.5 text-rose-600" />
                  )}
                  <span>
                    {primaryPeriod.name}: {primaryPeriod.status.toUpperCase()}
                  </span>
                </button>

                {primaryPeriod.status !== "closed" &&
                  (confirmClosePeriod ? (
                    <div className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-xs">
                      <span className="font-medium text-amber-900">Close?</span>
                      <button
                        id="period-close-confirm"
                        type="button"
                        disabled={closePeriodMutation.isPending}
                        onClick={() => closePeriodMutation.mutate()}
                        className="rounded bg-stone-900 px-1.5 py-0.5 text-[11px] font-medium text-white hover:bg-stone-800 disabled:opacity-50"
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        disabled={closePeriodMutation.isPending}
                        onClick={() => setConfirmClosePeriod(false)}
                        className="rounded border border-stone-300 bg-white px-1.5 py-0.5 text-[11px] text-stone-600 hover:bg-stone-100"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      id="period-close-btn"
                      type="button"
                      onClick={() => setConfirmClosePeriod(true)}
                      className="rounded-md border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-medium text-stone-600 transition-colors hover:border-amber-300 hover:bg-amber-50 hover:text-amber-900"
                      title="Permanently close this fiscal period (transfers P&L to Retained Earnings 3100)"
                    >
                      Close Period
                    </button>
                  ))}
              </div>
            )}

            {/* RBAC Actor Switcher */}
            <div className="flex min-w-0 max-w-full items-center gap-1.5 rounded-md border border-stone-200 bg-stone-50 px-2.5 py-1">
              <UserCheck className="h-3.5 w-3.5 text-stone-500" />
              <label htmlFor="actor-persona-select" className="sr-only">
                Active RBAC Role
              </label>
              <select
                id="actor-persona-select"
                value={activeActor.id}
                onChange={(e) => {
                  setSelectedActorId(e.target.value);
                  setKernelError(null);
                }}
                className="min-w-0 max-w-full truncate bg-transparent text-xs font-medium text-stone-800 focus:outline-none"
              >
                {actors.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.roles.join(", ")})
                  </option>
                ))}
              </select>
            </div>
          </div>
        </header>

        {/* Main Scroll Content */}
        <main className="mx-auto w-full max-w-6xl flex-1 space-y-5 p-4 sm:p-6">
          {activeView === "module" &&
            activeManifest &&
            (!selectedRecordId ? (
              <>
                <MetricStrip manifest={activeManifest} records={recordsQuery.data ?? []} />
                {recordsQuery.isError ? (
                  <div className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800">
                    <div className="flex items-center gap-2 font-semibold">
                      <Shield className="h-4 w-4" />
                      Kernel RBAC Blocked Read Access
                    </div>
                    <p className="mt-1 font-mono text-[11px]">
                      {recordsQuery.error instanceof Error
                        ? recordsQuery.error.message
                        : "Unauthorized"}
                    </p>
                  </div>
                ) : (
                  <CollectionView
                    manifest={activeManifest}
                    records={recordsQuery.data ?? []}
                    selectedRecordId={selectedRecordId}
                    actor={activeActor}
                    isCreating={createMutation.isPending}
                    onSelectRecord={(id) => {
                      setSelectedRecordId(id);
                      setKernelError(null);
                    }}
                    onCreateRecord={async (payload) => {
                      await createMutation.mutateAsync(payload);
                    }}
                  />
                )}
              </>
            ) : detailQuery.data ? (
              <RecordDetail
                key={`${detailQuery.data.record.id}:${detailQuery.data.record.version}`}
                manifest={activeManifest}
                record={detailQuery.data.record}
                auditLogs={detailQuery.data.auditLogs}
                journalEntries={detailQuery.data.journalEntries}
                actor={activeActor}
                isBusy={isBusy}
                kernelError={kernelError}
                onDismissError={() => setKernelError(null)}
                onBack={() => {
                  setSelectedRecordId(null);
                  setKernelError(null);
                }}
                onUpdateData={(patch) =>
                  updateMutation.mutate({
                    data: patch,
                    expectedVersion: detailQuery.data?.record.version,
                  })
                }
                onUpdateLines={(relationName: string, rows: LineItemRow[]) =>
                  updateMutation.mutate({
                    lines: { [relationName]: rows },
                    expectedVersion: detailQuery.data?.record.version,
                  })
                }
                onExecuteTransition={(transitionId, reason) =>
                  transitionMutation.mutate({ transitionId, reason })
                }
              />
            ) : detailQuery.isError ? (
              <div className="rounded-lg border border-rose-200 bg-rose-50 p-5 text-xs text-rose-900">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="font-semibold">Unable to Load Record from Kernel</div>
                    <p className="mt-1 font-mono text-[11px]">
                      {detailQuery.error instanceof Error
                        ? detailQuery.error.message
                        : "Request failed"}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedRecordId(null);
                      setKernelError(null);
                    }}
                    className="rounded-md border border-rose-300 bg-white px-3 py-1.5 text-xs font-medium text-rose-800 hover:bg-rose-100"
                  >
                    Back to List
                  </button>
                </div>
              </div>
            ) : (
              <div className="rounded-lg border border-stone-200 bg-white p-8 text-center text-xs text-stone-400">
                Loading record from kernel...
              </div>
            ))}

          {activeView === "ledger" && (
            <div className="space-y-5">
              <div className="rounded-xl border border-stone-200 bg-white shadow-2xs">
                <div className="flex items-center justify-between border-b border-stone-200 px-5 py-3.5">
                  <h2 className="text-xs font-semibold tracking-wider text-stone-700 uppercase">
                    Trial Balance
                  </h2>
                  {tb && (
                    <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 font-mono text-[11px] font-medium text-emerald-800">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {tb.isBalanced ? "Balanced" : "IMBALANCED"} · Total DR{" "}
                      {formatMoneyCents(tb.totalDebitCents)} = CR{" "}
                      {formatMoneyCents(tb.totalCreditCents)}
                    </span>
                  )}
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-stone-200 bg-stone-50 text-[11px] font-medium text-stone-500 uppercase">
                        <th className="px-5 py-2.5">Code</th>
                        <th className="px-5 py-2.5">Account</th>
                        <th className="px-5 py-2.5">Type</th>
                        <th className="px-5 py-2.5 text-right">Debits</th>
                        <th className="px-5 py-2.5 text-right">Credits</th>
                        <th className="px-5 py-2.5 text-right">Net Balance</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {(tb?.lines ?? []).map((acct) => (
                        <tr key={acct.accountCode} className="hover:bg-stone-50/70">
                          <td className="px-5 py-3 font-mono font-medium text-stone-900">
                            {acct.accountCode}
                          </td>
                          <td className="px-5 py-3 text-stone-800">{acct.accountName}</td>
                          <td className="px-5 py-3 font-mono text-[11px] text-stone-500 uppercase">
                            {acct.accountType}
                          </td>
                          <td className="px-5 py-3 text-right font-mono tabular-nums text-stone-700">
                            {formatMoneyCents(acct.debitCents)}
                          </td>
                          <td className="px-5 py-3 text-right font-mono tabular-nums text-stone-700">
                            {formatMoneyCents(acct.creditCents)}
                          </td>
                          <td className="px-5 py-3 text-right font-mono font-semibold tabular-nums text-stone-900">
                            {formatMoneyCents(acct.balanceCents)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="rounded-xl border border-stone-200 bg-white shadow-2xs">
                <div className="flex items-center justify-between border-b border-stone-200 px-5 py-3.5">
                  <h2 className="text-xs font-semibold tracking-wider text-stone-700 uppercase">
                    Posted Journal Entries ({journalEntriesQuery.data?.length ?? 0})
                  </h2>
                  <span className="font-mono text-[11px] text-stone-400">
                    Append-only · corrections via immutable reversing entries
                  </span>
                </div>
                {ledgerNotice && (
                  <div className="border-b border-rose-200 bg-rose-50 px-5 py-2.5 font-mono text-xs text-rose-800">
                    {ledgerNotice}
                  </div>
                )}
                <div className="divide-y divide-stone-100">
                  {(() => {
                    const entries = journalEntriesQuery.data ?? [];
                    const reversedIds = new Set(
                      entries
                        .map((item) => item.entry.reversedEntryId)
                        .filter((id): id is string => Boolean(id)),
                    );
                    return entries.map((je) => {
                      const isReversed = reversedIds.has(je.entry.id);
                      const isReversal = Boolean(je.entry.reversedEntryId);
                      const isFormOpen = reversingEntryId === je.entry.id;

                      return (
                        <div key={je.entry.id} className="px-5 py-3.5 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 font-medium text-stone-900">
                              <span>{je.entry.description}</span>
                              {isReversal && (
                                <span className="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-900">
                                  REVERSAL
                                </span>
                              )}
                              {isReversed && (
                                <span className="rounded bg-stone-200 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-stone-700">
                                  REVERSED
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-2.5">
                              <span className="font-mono text-[11px] text-stone-400">
                                {je.entry.moduleId} · {je.entry.transitionId} ·{" "}
                                {je.entry.id.slice(0, 14)}
                              </span>
                              {!isReversed && !isReversal && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setReversingEntryId(isFormOpen ? null : je.entry.id);
                                    setReversalReason("");
                                    setLedgerNotice(null);
                                  }}
                                  className="inline-flex items-center gap-1 rounded border border-stone-200 bg-white px-2 py-0.5 text-[11px] font-medium text-stone-600 hover:border-amber-300 hover:bg-amber-50 hover:text-amber-900"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                  Reverse
                                </button>
                              )}
                            </div>
                          </div>

                          {isFormOpen && (
                            <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-md border border-amber-200 bg-amber-50/60 p-2.5">
                              <input
                                type="text"
                                value={reversalReason}
                                onChange={(e) => setReversalReason(e.target.value)}
                                placeholder="Audit reason for immutable reversing entry..."
                                className="min-w-[240px] flex-1 rounded border border-amber-300 bg-white px-2.5 py-1 text-xs text-stone-900 focus:border-stone-900 focus:outline-none"
                              />
                              <button
                                type="button"
                                disabled={reverseEntryMutation.isPending}
                                onClick={() =>
                                  reverseEntryMutation.mutate({
                                    entryId: je.entry.id,
                                    reason: reversalReason,
                                  })
                                }
                                className="rounded bg-stone-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-stone-800 disabled:opacity-50"
                              >
                                Post Reversal
                              </button>
                              <button
                                type="button"
                                onClick={() => setReversingEntryId(null)}
                                className="rounded border border-stone-300 bg-white px-2 py-1 text-xs text-stone-600 hover:bg-stone-100"
                              >
                                Cancel
                              </button>
                            </div>
                          )}

                          <div className="mt-2 space-y-1">
                            {je.lines.map((line) => (
                              <div
                                key={line.id}
                                className="flex items-center justify-between font-mono text-[11px]"
                              >
                                <span className="text-stone-600">
                                  <span
                                    className={`mr-2 inline-block w-6 rounded px-1 text-center text-[10px] font-semibold ${
                                      line.side === "debit"
                                        ? "bg-sky-100 text-sky-800"
                                        : "bg-emerald-100 text-emerald-800"
                                    }`}
                                  >
                                    {line.side === "debit" ? "DR" : "CR"}
                                  </span>
                                  Account {line.accountCode}
                                  {line.memo ? ` — ${line.memo}` : ""}
                                </span>
                                <span className="font-semibold text-stone-900 tabular-nums">
                                  {formatMoneyCents(line.amountCents)}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    });
                  })()}
                </div>
              </div>
            </div>
          )}

          {activeView === "manifest" && activeManifest && (
            <div className="rounded-xl border border-stone-200 bg-white shadow-2xs">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 px-5 py-3.5">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs font-semibold text-stone-900">
                    {activeManifest.id}@{activeManifest.version}
                  </span>
                  <span className="text-xs text-stone-400">·</span>
                  <span className="text-xs text-stone-500">
                    {activeManifest.fields.length} fields · {activeManifest.states.length} states ·{" "}
                    {activeManifest.transitions.length} transitions
                  </span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {activeManifest.surfaces.web.primitives.map((p) => (
                    <span
                      key={p}
                      className="rounded bg-stone-100 px-2 py-0.5 font-mono text-[10px] text-stone-700"
                    >
                      {p}
                    </span>
                  ))}
                </div>
              </div>
              <pre className="max-h-[70vh] overflow-auto bg-stone-950 p-5 font-mono text-[11px] leading-relaxed text-stone-200">
                {JSON.stringify(activeManifest, null, 2)}
              </pre>
            </div>
          )}
          {activeView === "statements" && (
            <FinancialStatementsView
              statements={statementsQuery.data}
              isLoading={statementsQuery.isPending}
              error={statementsQuery.error}
              periods={periodsQuery.data}
              periodsLoading={periodsQuery.isPending}
              periodId={statementsPeriodId}
              onPeriodIdChange={setStatementsPeriodId}
              comparePeriodId={activeComparePeriodId}
              onComparePeriodIdChange={setComparePeriodId}
              comparison={comparativeStatementsQuery.data}
              comparisonLoading={comparativeStatementsQuery.isFetching}
              comparisonError={comparativeStatementsQuery.error}
              toolbar={
                <SchedulesPanel
                  periods={periodsQuery.data}
                  defaultPeriodId={schedulesDefaultPeriodId}
                  actorKey={activeActor.id}
                  actorLabel={`${activeActor.name} (${activeActor.roles.join(", ")})`}
                  modules={manifests}
                  onRun={(periodId, dryRun) => runSchedules(periodId, dryRun, activeActor)}
                  onPosted={invalidateAll}
                />
              }
            />
          )}
          {activeView === "trial-balance" && (
            <TrialBalanceView
              trialBalance={viewTrialBalanceQuery.data}
              isLoading={viewTrialBalanceQuery.isPending}
              error={viewTrialBalanceQuery.error}
              loadAccountLedger={(accountCode) => fetchAccountLedger(accountCode, bootstrapActor)}
              periods={periodsQuery.data}
              periodsLoading={periodsQuery.isPending}
              periodId={trialBalancePeriodId}
              onPeriodIdChange={setTrialBalancePeriodId}
            />
          )}
          {activeView === "outbox" && (
            <OutboxMonitorView
              events={outboxQuery.data ?? []}
              onDispatchPending={() => dispatchOutboxMutation.mutate()}
              isDispatching={dispatchOutboxMutation.isPending}
              dispatchNotice={dispatchNotice}
            />
          )}
          {activeView === "studio" && manifests.length > 0 && (
            <FactoryStudio manifests={manifests} />
          )}
        </main>
      </div>
    </div>
  );
}
