import { type ModuleManifest, formatMoneyCents } from "@tenon/manifest-sdk";
import { BookOpen, Clock, GitCommitHorizontal, Pencil, PlusCircle } from "lucide-react";
import type { AuditLogDto, JournalEntryDto } from "../lib/api.js";

export interface AuditTimelineProps {
  manifest: ModuleManifest;
  auditLogs: readonly AuditLogDto[];
  journalEntries: readonly JournalEntryDto[];
}

/**
 * Audited UI Primitive: AuditTimeline
 * Displays immutable append-only audit trail alongside linked balanced double-entry GL postings.
 */
export function AuditTimeline({ manifest, auditLogs, journalEntries }: AuditTimelineProps) {
  const entryMap = new Map(journalEntries.map((je) => [je.entry.id, je]));
  const accountNameMap = new Map(manifest.chartOfAccounts.map((a) => [a.code, a.name]));

  return (
    <div className="rounded-lg border border-stone-200 bg-white">
      <div className="flex items-center justify-between border-b border-stone-200 px-4 py-3">
        <div className="flex items-center gap-2">
          <Clock className="h-3.5 w-3.5 text-stone-500" />
          <h3 className="text-xs font-semibold tracking-wider text-stone-700 uppercase">
            Audit &amp; Ledger Timeline
          </h3>
        </div>
        <span className="font-mono text-[11px] text-stone-400">
          {auditLogs.length} events · {journalEntries.length} GL postings
        </span>
      </div>

      <ol className="divide-y divide-stone-100">
        {auditLogs.map((log) => {
          const linkedJe = log.journalEntryId ? entryMap.get(log.journalEntryId) : undefined;

          return (
            <li key={log.id} className="px-4 py-3 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2.5">
                  <div className="mt-0.5 text-stone-500">
                    {log.action === "create" ? (
                      <PlusCircle className="h-3.5 w-3.5 text-emerald-600" />
                    ) : log.action === "transition" ? (
                      <GitCommitHorizontal className="h-3.5 w-3.5 text-stone-800" />
                    ) : (
                      <Pencil className="h-3.5 w-3.5 text-sky-600" />
                    )}
                  </div>
                  <div>
                    <div className="font-medium text-stone-900">
                      {log.action === "create" && (
                        <span>
                          Created in <span className="font-mono">{log.toState}</span>
                        </span>
                      )}
                      {log.action === "update" && <span>Updated record fields / line items</span>}
                      {log.action === "transition" && (
                        <span>
                          Transition <span className="font-mono">{log.transitionId}</span>:{" "}
                          <span className="font-mono text-stone-500">{log.fromState}</span> →{" "}
                          <span className="font-mono font-semibold text-stone-900">
                            {log.toState}
                          </span>
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-stone-500">
                      <span>Actor: {log.actorId}</span>
                      <span className="rounded bg-stone-100 px-1.5 py-0.2 font-mono text-[10px]">
                        {log.actorRoles.join(", ")}
                      </span>
                    </div>
                    {log.reason && (
                      <p className="mt-1 rounded bg-stone-50 px-2 py-1 text-[11px] text-stone-600 italic">
                        &ldquo;{log.reason}&rdquo;
                      </p>
                    )}

                    {linkedJe && (
                      <div className="mt-2 rounded-md border border-stone-200 bg-stone-50/80 p-2.5">
                        <div className="flex items-center justify-between text-[11px] font-medium text-stone-700">
                          <span className="inline-flex items-center gap-1">
                            <BookOpen className="h-3 w-3 text-emerald-700" />
                            {linkedJe.entry.description}
                          </span>
                          <span className="font-mono text-[10px] text-stone-400">
                            {linkedJe.entry.id.slice(0, 14)}
                          </span>
                        </div>
                        <div className="mt-1.5 space-y-1">
                          {linkedJe.lines.map((line) => (
                            <div
                              key={line.id}
                              className="flex items-center justify-between font-mono text-[11px]"
                            >
                              <span className="text-stone-600">
                                <span
                                  className={`mr-1.5 inline-block w-6 rounded px-1 text-center text-[10px] font-semibold ${
                                    line.side === "debit"
                                      ? "bg-sky-100 text-sky-800"
                                      : "bg-emerald-100 text-emerald-800"
                                  }`}
                                >
                                  {line.side === "debit" ? "DR" : "CR"}
                                </span>
                                {line.accountCode} · {accountNameMap.get(line.accountCode) ?? ""}
                              </span>
                              <span className="font-semibold text-stone-900 tabular-nums">
                                {formatMoneyCents(line.amountCents)}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                <time className="shrink-0 font-mono text-[10px] text-stone-400">
                  {new Date(log.createdAt).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                    second: "2-digit",
                  })}
                </time>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
