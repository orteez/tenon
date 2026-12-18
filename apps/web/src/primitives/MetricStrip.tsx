import { type ModuleManifest, formatMoneyCents } from "@tenon/manifest-sdk";
import type { RecordDto } from "../lib/api.js";

export interface MetricStripProps {
  manifest: ModuleManifest;
  records: readonly RecordDto[];
}

/**
 * Audited UI Primitive: MetricStrip
 * Computes aggregate KPIs purely from manifest.surfaces.web.collection.metrics.
 */
export function MetricStrip({ manifest, records }: MetricStripProps) {
  const metrics = manifest.surfaces.web.collection.metrics;
  if (metrics.length === 0) return null;

  return (
    <section
      aria-label={`${manifest.name} metrics`}
      className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"
    >
      {metrics.map((metric) => {
        const filtered = metric.filterStates
          ? records.filter((r) => metric.filterStates?.includes(r.state))
          : records;

        let rawValue = 0;
        if (metric.aggregation === "count") {
          rawValue = filtered.length;
        } else if (metric.aggregation === "sum" && metric.field) {
          for (const rec of filtered) {
            const val = rec.data[metric.field];
            if (typeof val === "number" && Number.isFinite(val)) {
              rawValue += val;
            }
          }
        }

        const formatted =
          metric.format === "money"
            ? formatMoneyCents(rawValue)
            : new Intl.NumberFormat("en-US").format(rawValue);

        return (
          <div
            key={metric.id}
            className="min-w-0 rounded-lg border border-stone-200/90 bg-white px-4 py-3.5 shadow-2xs"
          >
            <div className="truncate text-[11px] font-medium tracking-wider text-stone-500 uppercase">
              {metric.label}
            </div>
            <div className="mt-1.5 truncate text-xl font-semibold tracking-tight text-stone-900 tabular-nums xl:text-2xl">
              {formatted}
            </div>
            {metric.filterStates && metric.filterStates.length > 0 && (
              <div className="mt-1 text-[11px] text-stone-400">
                States: {metric.filterStates.join(", ")}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
