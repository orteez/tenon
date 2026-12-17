import {
  type LineFieldDefinition,
  type LineItemRow,
  type ModuleManifest,
  type RelationDefinition,
  computeDerivedFields,
  formatMoneyCents,
} from "@tenon/manifest-sdk";
import { Plus, Save, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { RecordDto } from "../lib/api.js";

export interface LineItemEditorProps {
  manifest: ModuleManifest;
  record: RecordDto;
  relation: RelationDefinition;
  editable: boolean;
  isSaving: boolean;
  onSaveLines: (relationName: string, rows: LineItemRow[]) => void;
}

function buildEmptyRow(lineFields: readonly LineFieldDefinition[]): LineItemRow {
  const row: LineItemRow = {
    id: `li_${Math.random().toString(36).slice(2, 8)}`,
  };
  for (const lf of lineFields) {
    if (lf.computed) continue;
    if (lf.defaultValue !== undefined) {
      row[lf.name] = lf.defaultValue;
    } else if (lf.type === "integer" || lf.type === "money") {
      row[lf.name] = lf.min ?? 1;
    } else if (lf.type === "boolean") {
      row[lf.name] = false;
    } else if (lf.type === "enum") {
      row[lf.name] = lf.enumValues?.[0] ?? "";
    } else {
      row[lf.name] = "";
    }
  }
  return row;
}

/**
 * Audited UI Primitive: LineItemEditor
 * Dynamically renders and edits line-item relations declared in manifest.relations.
 */
export function LineItemEditor({
  manifest,
  record,
  relation,
  editable,
  isSaving,
  onSaveLines,
}: LineItemEditorProps) {
  const lineFields = relation.lineFields ?? [];
  const [draftRows, setDraftRows] = useState<LineItemRow[]>(
    () => record.lines[relation.name] ?? [],
  );
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    setDraftRows(record.lines[relation.name] ?? []);
    setDirty(false);
  }, [record.lines, relation.name]);

  const preview = computeDerivedFields(manifest, record.data, {
    ...record.lines,
    [relation.name]: draftRows,
  });
  const computedRows = preview.lines[relation.name] ?? [];

  const updateCell = (rowIdx: number, field: LineFieldDefinition, rawValue: string) => {
    setDraftRows((prev) =>
      prev.map((row, idx) => {
        if (idx !== rowIdx) return row;
        if (field.type === "integer") {
          const parsed = Number.parseInt(rawValue || "0", 10);
          return { ...row, [field.name]: Number.isFinite(parsed) ? parsed : 0 };
        }
        if (field.type === "money") {
          const dollars = Number.parseFloat(rawValue || "0");
          const cents = Number.isFinite(dollars) ? Math.round(dollars * 100) : 0;
          return { ...row, [field.name]: cents };
        }
        return { ...row, [field.name]: rawValue };
      }),
    );
    setDirty(true);
  };

  const addRow = () => {
    setDraftRows((prev) => [...prev, buildEmptyRow(lineFields)]);
    setDirty(true);
  };

  const removeRow = (rowIdx: number) => {
    setDraftRows((prev) => prev.filter((_, idx) => idx !== rowIdx));
    setDirty(true);
  };

  return (
    <div className="rounded-lg border border-stone-200 bg-white">
      <div className="flex items-center justify-between border-b border-stone-200 px-4 py-3">
        <div>
          <h3 className="text-xs font-semibold tracking-wider text-stone-700 uppercase">
            {relation.label}
          </h3>
          <p className="text-[11px] text-stone-500">
            {editable
              ? "Editable in current state — line totals recompute deterministically via manifest SDK."
              : "Locked in current state — line items are immutable."}
          </p>
        </div>
        {editable && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={addRow}
              className="inline-flex items-center gap-1 rounded-md border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-50"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Row
            </button>
            {dirty && (
              <button
                type="button"
                disabled={isSaving}
                onClick={() => onSaveLines(relation.name, draftRows)}
                className="inline-flex items-center gap-1 rounded-md bg-stone-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-stone-800 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                Save Lines
              </button>
            )}
          </div>
        )}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-stone-200 bg-stone-50/70 text-[11px] font-medium text-stone-500 uppercase">
              {lineFields.map((lf) => (
                <th
                  key={lf.name}
                  className={`px-3 py-2 ${lf.type === "money" || lf.type === "integer" ? "text-right" : ""}`}
                >
                  {lf.label}
                </th>
              ))}
              {editable && <th className="w-10 px-2 py-2" />}
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {computedRows.length === 0 ? (
              <tr>
                <td
                  colSpan={lineFields.length + (editable ? 1 : 0)}
                  className="px-4 py-6 text-center text-stone-400"
                >
                  No line items yet.
                </td>
              </tr>
            ) : (
              computedRows.map((row, rowIdx) => (
                <tr key={String(row.id ?? rowIdx)} className="hover:bg-stone-50/60">
                  {lineFields.map((lf) => {
                    const value = row[lf.name];
                    const isNumeric = lf.type === "money" || lf.type === "integer";

                    if (!editable || lf.readOnly || lf.computed) {
                      const display =
                        lf.type === "money"
                          ? formatMoneyCents(Number(value ?? 0))
                          : String(value ?? "—");
                      return (
                        <td
                          key={lf.name}
                          className={`px-3 py-2.5 ${
                            isNumeric ? "text-right font-mono tabular-nums" : "text-stone-800"
                          } ${lf.computed ? "font-semibold text-stone-900" : ""}`}
                        >
                          {display}
                        </td>
                      );
                    }

                    const rawInputVal =
                      lf.type === "money"
                        ? (Number(value ?? 0) / 100).toFixed(2)
                        : String(value ?? "");

                    return (
                      <td key={lf.name} className="px-2 py-1.5">
                        <input
                          type={lf.type === "integer" || lf.type === "money" ? "number" : "text"}
                          step={lf.type === "money" ? "0.01" : "1"}
                          value={rawInputVal}
                          onChange={(e) => updateCell(rowIdx, lf, e.target.value)}
                          className={`w-full rounded border border-stone-200 bg-stone-50/50 px-2 py-1 text-xs text-stone-900 focus:border-stone-900 focus:bg-white focus:outline-none ${
                            isNumeric ? "text-right font-mono tabular-nums" : ""
                          }`}
                        />
                      </td>
                    );
                  })}
                  {editable && (
                    <td className="px-2 py-1.5 text-right">
                      <button
                        type="button"
                        onClick={() => removeRow(rowIdx)}
                        className="rounded p-1 text-stone-400 hover:bg-rose-50 hover:text-rose-600"
                        title="Remove line item"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
