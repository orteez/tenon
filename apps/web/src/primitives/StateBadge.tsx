import type { StateDefinition, StateTone } from "@tenon/manifest-sdk";

const TONE_CLASSES: Record<StateTone, string> = {
  neutral: "bg-stone-100 text-stone-700 border-stone-200",
  info: "bg-sky-50 text-sky-800 border-sky-200",
  warning: "bg-amber-50 text-amber-800 border-amber-200",
  success: "bg-emerald-50 text-emerald-800 border-emerald-200",
  danger: "bg-rose-50 text-rose-800 border-rose-200",
};

const DOT_CLASSES: Record<StateTone, string> = {
  neutral: "bg-stone-400",
  info: "bg-sky-500",
  warning: "bg-amber-500",
  success: "bg-emerald-500",
  danger: "bg-rose-500",
};

export function StateBadge({
  stateDef,
  fallback,
}: {
  stateDef?: StateDefinition;
  fallback: string;
}) {
  const tone: StateTone = stateDef?.tone ?? "neutral";
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border px-2 py-0.5 text-xs font-medium tracking-tight ${TONE_CLASSES[tone]}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${DOT_CLASSES[tone]}`} />
      {stateDef?.label ?? fallback}
    </span>
  );
}
