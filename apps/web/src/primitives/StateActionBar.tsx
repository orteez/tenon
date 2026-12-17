import type { ModuleManifest, TransitionDefinition, TransitionTone } from "@tenon/manifest-sdk";
import { ArrowRight, BookOpen, Lock, ShieldAlert } from "lucide-react";
import { useState } from "react";
import type { ActorIdentity, RecordDto } from "../lib/api.js";

export interface StateActionBarProps {
  manifest: ModuleManifest;
  record: RecordDto;
  actor: ActorIdentity;
  isPending: boolean;
  onExecuteTransition: (transitionId: string, reason?: string) => void;
}

const BUTTON_TONE_CLASSES: Record<TransitionTone, string> = {
  primary: "bg-stone-900 text-white hover:bg-stone-800 border-stone-900",
  secondary: "bg-white text-stone-800 hover:bg-stone-100 border-stone-300",
  success: "bg-emerald-700 text-white hover:bg-emerald-800 border-emerald-700",
  warning: "bg-amber-600 text-white hover:bg-amber-700 border-amber-600",
  danger: "bg-white text-rose-700 hover:bg-rose-50 border-rose-300",
};

/**
 * Audited UI Primitive: StateActionBar
 * Renders valid outgoing transitions for the record's current state directly from
 * manifest.transitions, surfacing RBAC requirements, ledger hooks, and reason prompts.
 */
export function StateActionBar({
  manifest,
  record,
  actor,
  isPending,
  onExecuteTransition,
}: StateActionBarProps) {
  const [reasonTarget, setReasonTarget] = useState<TransitionDefinition | null>(null);
  const [reasonText, setReasonText] = useState("");

  const outgoing = manifest.transitions.filter((t) => t.from.includes(record.state));

  if (outgoing.length === 0) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-stone-200 bg-stone-100/70 px-3.5 py-2.5 text-xs text-stone-600">
        <Lock className="h-3.5 w-3.5 text-stone-400" />
        <span>
          Terminal state <strong className="font-semibold text-stone-800">{record.state}</strong> —
          no further state transitions permitted.
        </span>
      </div>
    );
  }

  const handleClick = (tr: TransitionDefinition) => {
    if (tr.requiresReason) {
      setReasonTarget(tr);
      setReasonText("");
      return;
    }
    onExecuteTransition(tr.id);
  };

  const submitReason = () => {
    if (!reasonTarget) return;
    onExecuteTransition(reasonTarget.id, reasonText);
    setReasonTarget(null);
    setReasonText("");
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {outgoing.map((tr) => {
          const isAuthorized = tr.allowedRoles.some((r) => actor.roles.includes(r));
          const postsToLedger = tr.ledgerHooks.length > 0;

          return (
            <button
              key={tr.id}
              id={`transition-btn-${tr.id}`}
              type="button"
              disabled={isPending}
              onClick={() => handleClick(tr)}
              title={
                isAuthorized
                  ? `${tr.description ?? tr.label} (→ ${tr.to})`
                  : `Requires role: ${tr.allowedRoles.join(" or ")}. Clicking tests live kernel RBAC rejection.`
              }
              className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
                isAuthorized
                  ? BUTTON_TONE_CLASSES[tr.tone]
                  : "border-dashed border-stone-300 bg-stone-100 text-stone-500 hover:border-rose-300 hover:bg-rose-50/50 hover:text-rose-700"
              }`}
            >
              {!isAuthorized && <ShieldAlert className="h-3.5 w-3.5" />}
              <span>{tr.label}</span>
              {postsToLedger && (
                <span
                  className={`inline-flex items-center gap-0.5 rounded px-1 py-0.2 text-[10px] font-mono ${
                    isAuthorized ? "bg-black/15 text-current" : "bg-stone-200 text-stone-600"
                  }`}
                >
                  <BookOpen className="h-2.5 w-2.5" />
                  GL
                </span>
              )}
              <ArrowRight className="h-3 w-3 opacity-70" />
            </button>
          );
        })}
      </div>

      {reasonTarget && (
        <div className="rounded-lg border border-stone-300 bg-stone-50 p-3">
          <div className="flex items-center justify-between">
            <label
              htmlFor="transition-reason-input"
              className="text-xs font-semibold text-stone-800"
            >
              Reason required for &ldquo;{reasonTarget.label}&rdquo;
            </label>
            <span className="font-mono text-[11px] text-stone-500">
              {record.state} → {reasonTarget.to}
            </span>
          </div>
          {reasonTarget.confirmMessage && (
            <p className="mt-1 text-xs text-stone-500">{reasonTarget.confirmMessage}</p>
          )}
          <div className="mt-2 flex gap-2">
            <input
              id="transition-reason-input"
              type="text"
              value={reasonText}
              onChange={(e) => setReasonText(e.target.value)}
              placeholder="Enter audit justification..."
              className="flex-1 rounded-md border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-900 focus:border-stone-900 focus:outline-none"
            />
            <button
              type="button"
              onClick={submitReason}
              disabled={isPending}
              className="rounded-md bg-stone-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-stone-800 disabled:opacity-50"
            >
              Confirm
            </button>
            <button
              type="button"
              onClick={() => setReasonTarget(null)}
              className="rounded-md border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-100"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
