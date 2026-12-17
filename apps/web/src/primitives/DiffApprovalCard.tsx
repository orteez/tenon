import { type ModuleManifest, formatMoneyCents } from "@tenon/manifest-sdk";
import { CheckCircle2, FileDiff, ShieldCheck } from "lucide-react";
import type { ActorIdentity, RecordDto } from "../lib/api.js";

export interface DiffApprovalCardProps {
  manifest: ModuleManifest;
  record: RecordDto;
  actor: ActorIdentity;
  isPending: boolean;
  onApprove: (transitionId: string) => void;
}

/**
 * Audited UI Primitive: DiffApprovalCard
 * Activates automatically whenever an outgoing transition declares `requiresApprovalDiff: true`.
 */
export function DiffApprovalCard({
  manifest,
  record,
  actor,
  isPending,
  onApprove,
}: DiffApprovalCardProps) {
  const approvalTransition = manifest.transitions.find(
    (t) => t.from.includes(record.state) && t.requiresApprovalDiff,
  );
  if (!approvalTransition) return null;

  const canApprove = approvalTransition.allowedRoles.some((r) => actor.roles.includes(r));
  const moneyFields = manifest.fields.filter((f) => f.type === "money");
  const nextLedgerTransitions = manifest.transitions.filter(
    (t) => t.from.includes(approvalTransition.to) && t.ledgerHooks.length > 0,
  );

  return (
    <div className="rounded-lg border border-amber-300/80 bg-amber-50/50 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 rounded-md bg-amber-100 p-1.5 text-amber-800">
            <FileDiff className="h-4 w-4" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-xs font-semibold text-amber-950">
                Approval Gate: {approvalTransition.label}
              </h3>
              <span className="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[10px] text-amber-900">
                {record.state} → {approvalTransition.to}
              </span>
            </div>
            <p className="mt-1 text-xs text-amber-900/80">
              {approvalTransition.description ??
                "Review commitment summary before authorizing downstream execution."}
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={isPending}
          onClick={() => onApprove(approvalTransition.id)}
          className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
            canApprove
              ? "bg-emerald-700 text-white hover:bg-emerald-800"
              : "border border-dashed border-amber-400 bg-white text-amber-800 hover:bg-amber-100"
          }`}
        >
          <CheckCircle2 className="h-3.5 w-3.5" />
          {canApprove
            ? approvalTransition.label
            : `Requires ${approvalTransition.allowedRoles.join(" / ")}`}
        </button>
      </div>

      <div className="mt-3 grid grid-cols-1 gap-2 border-t border-amber-200/80 pt-3 sm:grid-cols-2">
        {moneyFields.map((mf) => (
          <div
            key={mf.name}
            className="flex items-center justify-between rounded-md bg-white/80 px-3 py-2 text-xs"
          >
            <span className="text-stone-500">{mf.label}</span>
            <span className="font-mono font-semibold text-stone-900 tabular-nums">
              {formatMoneyCents(Number(record.data[mf.name] ?? 0))}
            </span>
          </div>
        ))}
        <div className="flex items-center justify-between rounded-md bg-white/80 px-3 py-2 text-xs">
          <span className="inline-flex items-center gap-1 text-stone-500">
            <ShieldCheck className="h-3.5 w-3.5 text-amber-700" />
            Authorized Roles
          </span>
          <span className="font-mono text-[11px] text-stone-700">
            {approvalTransition.allowedRoles.join(", ")}
          </span>
        </div>
      </div>

      {nextLedgerTransitions.length > 0 && (
        <div className="mt-2.5 text-[11px] text-amber-900/80">
          Downstream GL impact upon{" "}
          <span className="font-mono font-medium">{nextLedgerTransitions[0]?.id}</span>:{" "}
          {nextLedgerTransitions[0]?.ledgerHooks[0]?.entries
            .map((e) => `${e.side.toUpperCase()} ${e.accountCode}`)
            .join(" / ")}
        </div>
      )}
    </div>
  );
}
