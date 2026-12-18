import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Inbox,
  Send,
} from "lucide-react";
import { Fragment, useMemo, useState } from "react";

export type OutboxEventStatus = "pending" | "dispatched" | "failed";

export interface OutboxEventDto {
  id: string;
  topic: string;
  moduleId: string;
  recordId: string;
  transitionId: string;
  auditLogId: string;
  idempotencyKey: string;
  status: OutboxEventStatus;
  attempts: number;
  dispatchedAt: string | null;
  lastError: string | null;
  createdAt: string;
  payload: Record<string, unknown>;
}

export interface OutboxMonitorViewProps {
  events: readonly OutboxEventDto[];
  onDispatchPending?: () => void;
  isDispatching?: boolean;
  dispatchNotice?: string | null;
}

type StatusFilter = "all" | OutboxEventStatus;

const STATUS_BADGE_CLASSES: Record<OutboxEventStatus, string> = {
  pending: "border-amber-200 bg-amber-50 text-amber-800",
  dispatched: "border-emerald-200 bg-emerald-50 text-emerald-800",
  failed: "border-rose-200 bg-rose-50 text-rose-800",
};

const STATUS_DOT_CLASSES: Record<OutboxEventStatus, string> = {
  pending: "bg-amber-500",
  dispatched: "bg-emerald-500",
  failed: "bg-rose-500",
};

const STATUS_LABELS: Record<OutboxEventStatus, string> = {
  pending: "Pending",
  dispatched: "Dispatched",
  failed: "Failed",
};

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString("en-US", {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function truncateMiddle(value: string, maxLen = 22): string {
  if (value.length <= maxLen) return value;
  const keep = Math.max(4, Math.floor((maxLen - 3) / 2));
  return `${value.slice(0, keep)}...${value.slice(-keep)}`;
}

export function OutboxMonitorView({
  events,
  onDispatchPending,
  isDispatching = false,
  dispatchNotice,
}: OutboxMonitorViewProps) {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());

  const counts = useMemo(() => {
    let pending = 0;
    let dispatched = 0;
    let failed = 0;
    for (const event of events) {
      if (event.status === "pending") {
        pending += 1;
      } else if (event.status === "dispatched") {
        dispatched += 1;
      } else if (event.status === "failed") {
        failed += 1;
      }
    }
    return {
      total: events.length,
      pending,
      dispatched,
      failed,
    };
  }, [events]);

  const filteredEvents = useMemo(() => {
    if (statusFilter === "all") return events;
    return events.filter((event) => event.status === statusFilter);
  }, [events, statusFilter]);

  const toggleExpanded = (eventId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(eventId)) {
        next.delete(eventId);
      } else {
        next.add(eventId);
      }
      return next;
    });
  };

  const filterOptions: ReadonlyArray<{
    id: StatusFilter;
    label: string;
    count: number;
    dotClass?: string;
  }> = [
    { id: "all", label: "All", count: counts.total },
    {
      id: "pending",
      label: "Pending",
      count: counts.pending,
      dotClass: STATUS_DOT_CLASSES.pending,
    },
    {
      id: "dispatched",
      label: "Dispatched",
      count: counts.dispatched,
      dotClass: STATUS_DOT_CLASSES.dispatched,
    },
    { id: "failed", label: "Failed", count: counts.failed, dotClass: STATUS_DOT_CLASSES.failed },
  ];

  const trimmedDispatchNotice = dispatchNotice?.trim() ?? "";

  return (
    <div className="space-y-5">
      {/* Status Summary Strip */}
      <section
        aria-label="Transactional outbox status summary"
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
      >
        <div className="rounded-lg border border-stone-200/90 bg-white px-4 py-3.5 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium tracking-wider text-stone-500 uppercase">
              Total Events
            </span>
            <Inbox className="h-3.5 w-3.5 text-stone-400" />
          </div>
          <div className="mt-1.5 font-mono text-2xl font-semibold tracking-tight text-stone-900 tabular-nums">
            {counts.total}
          </div>
          <div className="mt-1 text-[11px] text-stone-400">
            Atomic 1:1 with committed transitions
          </div>
        </div>

        <div className="rounded-lg border border-stone-200/90 bg-white px-4 py-3.5 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium tracking-wider text-stone-500 uppercase">
              Pending
            </span>
            <Clock className="h-3.5 w-3.5 text-amber-600" />
          </div>
          <div className="mt-1.5 font-mono text-2xl font-semibold tracking-tight text-amber-800 tabular-nums">
            {counts.pending}
          </div>
          <div className="mt-1 text-[11px] text-stone-400">Queued for pg-boss relay</div>
        </div>

        <div className="rounded-lg border border-stone-200/90 bg-white px-4 py-3.5 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium tracking-wider text-stone-500 uppercase">
              Dispatched
            </span>
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
          </div>
          <div className="mt-1.5 font-mono text-2xl font-semibold tracking-tight text-emerald-800 tabular-nums">
            {counts.dispatched}
          </div>
          <div className="mt-1 text-[11px] text-stone-400">Published with singletonKey</div>
        </div>

        <div className="rounded-lg border border-stone-200/90 bg-white px-4 py-3.5 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium tracking-wider text-stone-500 uppercase">
              Failed
            </span>
            <AlertTriangle
              className={`h-3.5 w-3.5 ${counts.failed > 0 ? "text-rose-600" : "text-stone-400"}`}
            />
          </div>
          <div
            className={`mt-1.5 font-mono text-2xl font-semibold tracking-tight tabular-nums ${
              counts.failed > 0 ? "text-rose-700" : "text-stone-900"
            }`}
          >
            {counts.failed}
          </div>
          <div className="mt-1 text-[11px] text-stone-400">Exhausted dispatcher retries</div>
        </div>
      </section>

      {/* Outbox Event Table */}
      <section className="overflow-hidden rounded-xl border border-stone-200 bg-white shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Send className="h-3.5 w-3.5 text-stone-500" />
            <h2 className="text-xs font-semibold tracking-wider text-stone-700 uppercase">
              Transactional Outbox Events
            </h2>
            <span className="font-mono text-[11px] text-stone-400 tabular-nums">
              ({filteredEvents.length} of {counts.total})
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <fieldset className="m-0 flex flex-wrap items-center gap-1.5 border-0 p-0">
              <legend className="sr-only">Filter outbox events by status</legend>
              {filterOptions.map((option) => {
                const isActive = statusFilter === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => setStatusFilter(option.id)}
                    aria-pressed={isActive}
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      isActive
                        ? "border-stone-900 bg-stone-900 text-white"
                        : "border-stone-200 bg-white text-stone-700 hover:bg-stone-50"
                    }`}
                  >
                    {option.dotClass && (
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          isActive ? "bg-white/90" : option.dotClass
                        }`}
                      />
                    )}
                    <span>{option.label}</span>
                    <span
                      className={`font-mono text-[10px] tabular-nums ${
                        isActive ? "text-stone-300" : "text-stone-400"
                      }`}
                    >
                      {option.count}
                    </span>
                  </button>
                );
              })}
            </fieldset>

            {onDispatchPending && (
              <button
                id="dispatch-outbox-btn"
                type="button"
                onClick={onDispatchPending}
                disabled={isDispatching || counts.pending === 0}
                className="inline-flex items-center gap-1.5 rounded-md border border-emerald-700 bg-emerald-700 px-2.5 py-1 text-[11px] font-medium text-white shadow-2xs transition-colors hover:bg-emerald-800 disabled:cursor-not-allowed disabled:border-stone-200 disabled:bg-stone-100 disabled:text-stone-400"
              >
                <Send className="h-3 w-3" />
                <span>
                  {isDispatching ? "Dispatching..." : `Dispatch Pending (${counts.pending})`}
                </span>
              </button>
            )}
          </div>
        </div>

        {trimmedDispatchNotice.length > 0 && (
          <output
            aria-live="polite"
            className="flex items-center gap-2 border-b border-emerald-200/80 bg-emerald-50/70 px-5 py-2 text-xs text-emerald-800"
          >
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
            <span>{trimmedDispatchNotice}</span>
          </output>
        )}

        {filteredEvents.length === 0 ? (
          <div className="px-5 py-10 text-center text-xs text-stone-500">
            {counts.total === 0
              ? "No transactional outbox events have been emitted yet."
              : `No ${statusFilter} outbox events match the selected filter.`}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-stone-200 bg-stone-50 text-[11px] font-medium text-stone-500 uppercase">
                  <th scope="col" className="w-8 py-2.5 pl-3 pr-1">
                    <span className="sr-only">Inspect Payload</span>
                  </th>
                  <th scope="col" className="px-2 py-2.5 whitespace-nowrap">
                    Topic
                  </th>
                  <th scope="col" className="px-2 py-2.5 whitespace-nowrap">
                    Module / Transition
                  </th>
                  <th scope="col" className="px-2 py-2.5 whitespace-nowrap">
                    Record ID
                  </th>
                  <th scope="col" className="px-2 py-2.5 whitespace-nowrap">
                    Idempotency Key
                  </th>
                  <th scope="col" className="px-2 py-2.5 whitespace-nowrap">
                    Status
                  </th>
                  <th scope="col" className="px-2 py-2.5 text-right whitespace-nowrap">
                    Attempts
                  </th>
                  <th scope="col" className="py-2.5 pl-2 pr-4 text-right whitespace-nowrap">
                    Created
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {filteredEvents.map((event) => {
                  const isExpanded = expandedIds.has(event.id);
                  return (
                    <Fragment key={event.id}>
                      <tr
                        className={`transition-colors ${
                          isExpanded ? "bg-stone-50/90" : "hover:bg-stone-50/70"
                        }`}
                      >
                        <td className="py-2.5 pl-3 pr-1 align-middle">
                          <button
                            type="button"
                            onClick={() => toggleExpanded(event.id)}
                            aria-expanded={isExpanded}
                            aria-label={`${isExpanded ? "Collapse" : "Expand"} payload for ${event.id}`}
                            className="inline-flex h-6 w-6 items-center justify-center rounded border border-transparent text-stone-500 hover:border-stone-200 hover:bg-white hover:text-stone-900"
                          >
                            {isExpanded ? (
                              <ChevronDown className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </td>
                        <td className="px-2 py-2.5 align-middle">
                          <button
                            type="button"
                            onClick={() => toggleExpanded(event.id)}
                            title={event.topic}
                            className="block max-w-[165px] truncate text-left font-mono text-[11px] font-medium text-stone-900 hover:underline"
                          >
                            {event.topic}
                          </button>
                        </td>
                        <td
                          className="max-w-[165px] truncate px-2 py-2.5 align-middle font-mono text-[11px]"
                          title={`${event.moduleId} / ${event.transitionId}`}
                        >
                          <span className="font-medium text-stone-800">{event.moduleId}</span>
                          <span className="mx-1 text-stone-300">/</span>
                          <span className="text-stone-600">{event.transitionId}</span>
                        </td>
                        <td
                          className="px-2 py-2.5 align-middle font-mono text-[11px] whitespace-nowrap text-stone-600"
                          title={event.recordId}
                        >
                          {truncateMiddle(event.recordId, 14)}
                        </td>
                        <td
                          className="max-w-[140px] truncate px-2 py-2.5 align-middle font-mono text-[11px] text-stone-500"
                          title={event.idempotencyKey}
                        >
                          {event.idempotencyKey}
                        </td>
                        <td className="px-2 py-2.5 align-middle">
                          <span
                            className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-medium tracking-tight ${STATUS_BADGE_CLASSES[event.status]}`}
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${STATUS_DOT_CLASSES[event.status]}`}
                            />
                            {STATUS_LABELS[event.status]}
                          </span>
                        </td>
                        <td className="px-2 py-2.5 text-right align-middle font-mono text-[11px] text-stone-700 tabular-nums">
                          {event.attempts}
                        </td>
                        <td
                          className="py-2.5 pl-2 pr-4 text-right align-middle font-mono text-[11px] whitespace-nowrap text-stone-500 tabular-nums"
                          title={event.createdAt}
                        >
                          {formatTimestamp(event.createdAt)}
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr className="bg-stone-50/80">
                          <td colSpan={8} className="px-5 py-4">
                            <div className="space-y-3">
                              <dl className="grid grid-cols-1 gap-x-6 gap-y-2 rounded-lg border border-stone-200/80 bg-white px-4 py-3 text-[11px] sm:grid-cols-2 lg:grid-cols-4">
                                <div>
                                  <dt className="font-medium tracking-wider text-stone-400 uppercase">
                                    Event ID
                                  </dt>
                                  <dd className="mt-0.5 break-all font-mono text-stone-800">
                                    {event.id}
                                  </dd>
                                </div>
                                <div>
                                  <dt className="font-medium tracking-wider text-stone-400 uppercase">
                                    Audit Log ID
                                  </dt>
                                  <dd className="mt-0.5 break-all font-mono text-stone-800">
                                    {event.auditLogId}
                                  </dd>
                                </div>
                                <div>
                                  <dt className="font-medium tracking-wider text-stone-400 uppercase">
                                    Idempotency Key
                                  </dt>
                                  <dd className="mt-0.5 break-all font-mono text-stone-800">
                                    {event.idempotencyKey}
                                  </dd>
                                </div>
                                <div>
                                  <dt className="font-medium tracking-wider text-stone-400 uppercase">
                                    Dispatched At
                                  </dt>
                                  <dd className="mt-0.5 font-mono text-stone-800 tabular-nums">
                                    {event.dispatchedAt
                                      ? formatTimestamp(event.dispatchedAt)
                                      : "Not yet dispatched"}
                                  </dd>
                                </div>
                              </dl>

                              {event.lastError && (
                                <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
                                  <div className="font-semibold">Last Dispatcher Error</div>
                                  <div className="mt-1 font-mono text-[11px]">
                                    {event.lastError}
                                  </div>
                                </div>
                              )}

                              <div>
                                <div className="mb-1.5 text-[10px] font-semibold tracking-wider text-stone-500 uppercase">
                                  Event Payload (JSON)
                                </div>
                                <pre className="max-h-72 overflow-auto rounded-lg border border-stone-200 bg-stone-950 p-3.5 font-mono text-[11px] leading-relaxed text-stone-200">
                                  {JSON.stringify(event.payload, null, 2)}
                                </pre>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
