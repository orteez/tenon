import type { LineItemRow, ModuleManifest } from "@tenon/manifest-sdk";
import { ScanBarcode } from "lucide-react";
import { useState } from "react";
import type { RecordDto } from "../lib/api.js";

export interface CaptureInputProps {
  manifest: ModuleManifest;
  record: RecordDto;
  editable: boolean;
  onQuickAddLine: (relationName: string, rows: LineItemRow[]) => void;
}

/**
 * Audited UI Primitive: CaptureInput
 * Quick barcode/SKU line capture driven by manifest.surfaces.web.detail.lineItemRelation.
 */
export function CaptureInput({ manifest, record, editable, onQuickAddLine }: CaptureInputProps) {
  const [input, setInput] = useState("");
  const relName = manifest.surfaces.web.detail.lineItemRelation;
  if (!editable || !relName) return null;

  const relation = manifest.relations.find((r) => r.name === relName);
  if (!relation?.lineFields) return null;

  const handleCapture = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = input.trim();
    if (!raw) return;

    // Supports format: "SKU-101 | Description | qty | unitPriceDollars" or bare "SKU-101"
    const parts = raw.split("|").map((s) => s.trim());
    const sku = parts[0] || raw.toUpperCase();
    const description = parts[1] || `Captured item ${sku}`;
    const quantity = Number.parseInt(parts[2] ?? "1", 10) || 1;
    const priceDollars = Number.parseFloat(parts[3] ?? "25") || 25;

    const newRow: LineItemRow = {
      id: `cap_${Math.random().toString(36).slice(2, 8)}`,
    };
    for (const lf of relation.lineFields ?? []) {
      if (lf.computed) continue;
      if (lf.name === "sku") newRow[lf.name] = sku;
      else if (lf.name === "description") newRow[lf.name] = description;
      else if (lf.type === "integer") newRow[lf.name] = quantity;
      else if (lf.type === "money") newRow[lf.name] = Math.round(priceDollars * 100);
      else newRow[lf.name] = lf.defaultValue ?? "";
    }

    const existing = record.lines[relName] ?? [];
    onQuickAddLine(relName, [...existing, newRow]);
    setInput("");
  };

  return (
    <form
      onSubmit={handleCapture}
      className="flex items-center gap-2 rounded-lg border border-stone-200 bg-stone-50/70 px-3 py-2"
    >
      <ScanBarcode className="h-4 w-4 shrink-0 text-stone-500" />
      <input
        type="text"
        value={input}
        onChange={(e) => setInput(e.target.value)}
        placeholder="Quick capture line item: SKU-200 | Motor Assembly | 5 | 140.00"
        className="flex-1 bg-transparent text-xs text-stone-900 placeholder:text-stone-400 focus:outline-none"
      />
      <button
        type="submit"
        className="rounded border border-stone-300 bg-white px-2.5 py-1 text-[11px] font-medium text-stone-700 hover:bg-stone-100"
      >
        Capture
      </button>
    </form>
  );
}
