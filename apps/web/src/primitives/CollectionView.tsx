import {
  type ColumnDef,
  type SortingState,
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
} from "@tanstack/react-table";
import {
  type FieldDefinition,
  type LineItemRow,
  type ModuleManifest,
  type RecordData,
  type RecordLines,
  formatMoneyCents,
  getStateDefinition,
} from "@tenon/manifest-sdk";
import { ArrowUpDown, Plus, Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import type { ActorIdentity, RecordDto } from "../lib/api.js";
import { StateBadge } from "./StateBadge.js";

export interface CollectionViewProps {
  manifest: ModuleManifest;
  records: readonly RecordDto[];
  selectedRecordId: string | null;
  actor: ActorIdentity;
  isCreating: boolean;
  onSelectRecord: (recordId: string) => void;
  onCreateRecord: (payload: { data: RecordData; lines: RecordLines }) => Promise<void>;
}

function formatEntityLabel(entityName: string): string {
  return entityName.replace(/([a-z])([A-Z])/g, "$1 $2");
}

function renderCellValue(field: FieldDefinition | undefined, value: unknown): React.ReactNode {
  if (value === undefined || value === null || value === "") {
    return <span className="text-stone-300">—</span>;
  }
  if (!field) {
    return <span>{String(value)}</span>;
  }
  if (field.type === "money") {
    return (
      <span className="font-mono font-medium text-stone-900 tabular-nums">
        {formatMoneyCents(Number(value))}
      </span>
    );
  }
  if (field.surfaceHint === "monospace") {
    return <span className="font-mono text-xs font-medium text-stone-900">{String(value)}</span>;
  }
  if (field.surfaceHint === "badge" || field.type === "enum") {
    return (
      <span className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-[11px] text-stone-700">
        {String(value)}
      </span>
    );
  }
  return <span className="text-stone-700">{String(value)}</span>;
}

function CreateRecordModal({
  manifest,
  isCreating,
  onClose,
  onSubmit,
}: {
  manifest: ModuleManifest;
  isCreating: boolean;
  onClose: () => void;
  onSubmit: (payload: { data: RecordData; lines: RecordLines }) => Promise<void>;
}) {
  const editableFields = manifest.fields.filter((f) => !f.computed && !f.readOnly);
  const lineRelation = manifest.relations.find((r) => r.kind === "line_items");

  const [formData, setFormData] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const f of editableFields) {
      if (f.defaultValue !== undefined) {
        initial[f.name] = String(f.defaultValue);
      } else if (f.type === "date") {
        initial[f.name] = new Date().toISOString().slice(0, 10);
      } else if (f.type === "enum" && f.enumValues?.[0]) {
        initial[f.name] = f.enumValues[0];
      } else {
        initial[f.name] = "";
      }
    }
    return initial;
  });

  const [firstLine, setFirstLine] = useState<Record<string, string>>(() => {
    const row: Record<string, string> = {};
    for (const lf of lineRelation?.lineFields ?? []) {
      if (lf.computed) continue;
      if (lf.defaultValue !== undefined) row[lf.name] = String(lf.defaultValue);
      else if (lf.type === "integer") row[lf.name] = "1";
      else if (lf.type === "money") row[lf.name] = "100.00";
      else row[lf.name] = "";
    }
    return row;
  });

  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const data: RecordData = {};
    for (const f of editableFields) {
      const raw = formData[f.name] ?? "";
      if (f.type === "integer") {
        data[f.name] = Number.parseInt(raw || "0", 10);
      } else if (f.type === "money") {
        data[f.name] = Math.round(Number.parseFloat(raw || "0") * 100);
      } else if (f.type === "boolean") {
        data[f.name] = raw === "true";
      } else if (raw.length > 0 || f.required) {
        data[f.name] = raw;
      }
    }

    const lines: RecordLines = {};
    if (lineRelation?.lineFields) {
      const row: LineItemRow = { id: `li_${Math.random().toString(36).slice(2, 8)}` };
      let hasAnyText = false;
      for (const lf of lineRelation.lineFields) {
        if (lf.computed) continue;
        const raw = firstLine[lf.name] ?? "";
        if (lf.type === "integer") {
          row[lf.name] = Number.parseInt(raw || "1", 10);
        } else if (lf.type === "money") {
          row[lf.name] = Math.round(Number.parseFloat(raw || "0") * 100);
        } else {
          row[lf.name] = raw;
          if (raw.trim().length > 0) hasAnyText = true;
        }
      }
      lines[lineRelation.name] = hasAnyText ? [row] : [];
    }

    try {
      await onSubmit({ data, lines });
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to create record");
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/40 p-4 backdrop-blur-[1px]">
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-stone-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-stone-200 px-5 py-4">
          <div>
            <h2 className="text-sm font-semibold text-stone-900">
              New {formatEntityLabel(manifest.entityName)}
            </h2>
            <p className="text-xs text-stone-500">
              Form dynamically generated from <span className="font-mono">{manifest.id}</span>{" "}
              manifest v{manifest.version}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 p-5">
          {errorMsg && (
            <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
              {errorMsg}
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {editableFields.map((field) => (
              <div key={field.name} className={field.type === "text" ? "sm:col-span-2" : undefined}>
                <label
                  htmlFor={`create-field-${field.name}`}
                  className="block text-[11px] font-medium text-stone-600"
                >
                  {field.label}
                  {field.required && <span className="ml-0.5 text-rose-500">*</span>}
                </label>
                {field.type === "enum" && field.enumValues ? (
                  <select
                    id={`create-field-${field.name}`}
                    value={formData[field.name] ?? ""}
                    onChange={(e) =>
                      setFormData((prev) => ({ ...prev, [field.name]: e.target.value }))
                    }
                    className="mt-1 w-full rounded-md border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-900 focus:border-stone-900 focus:outline-none"
                  >
                    {field.enumValues.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                ) : field.type === "text" ? (
                  <textarea
                    id={`create-field-${field.name}`}
                    rows={2}
                    placeholder={field.placeholder}
                    value={formData[field.name] ?? ""}
                    onChange={(e) =>
                      setFormData((prev) => ({ ...prev, [field.name]: e.target.value }))
                    }
                    className="mt-1 w-full rounded-md border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-900 focus:border-stone-900 focus:outline-none"
                  />
                ) : (
                  <input
                    id={`create-field-${field.name}`}
                    type={
                      field.type === "date"
                        ? "date"
                        : field.type === "integer" || field.type === "money"
                          ? "number"
                          : "text"
                    }
                    required={field.required}
                    placeholder={field.placeholder}
                    value={formData[field.name] ?? ""}
                    onChange={(e) =>
                      setFormData((prev) => ({ ...prev, [field.name]: e.target.value }))
                    }
                    className="mt-1 w-full rounded-md border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-900 focus:border-stone-900 focus:outline-none"
                  />
                )}
              </div>
            ))}
          </div>

          {lineRelation?.lineFields && (
            <div className="rounded-lg border border-stone-200 bg-stone-50/70 p-3">
              <div className="text-[11px] font-semibold tracking-wider text-stone-600 uppercase">
                Initial {lineRelation.label} Row
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {lineRelation.lineFields
                  .filter((lf) => !lf.computed)
                  .map((lf) => (
                    <div key={lf.name}>
                      <label
                        htmlFor={`create-line-${lf.name}`}
                        className="block text-[11px] text-stone-500"
                      >
                        {lf.label}
                        {lf.type === "money" ? " ($)" : ""}
                      </label>
                      <input
                        id={`create-line-${lf.name}`}
                        type={lf.type === "integer" || lf.type === "money" ? "number" : "text"}
                        step={lf.type === "money" ? "0.01" : "1"}
                        value={firstLine[lf.name] ?? ""}
                        onChange={(e) =>
                          setFirstLine((prev) => ({ ...prev, [lf.name]: e.target.value }))
                        }
                        className="mt-1 w-full rounded border border-stone-300 bg-white px-2 py-1 text-xs text-stone-900 focus:border-stone-900 focus:outline-none"
                      />
                    </div>
                  ))}
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 border-t border-stone-200 pt-3">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isCreating}
              className="rounded-md bg-stone-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-stone-800 disabled:opacity-50"
            >
              {isCreating ? "Creating..." : `Create ${formatEntityLabel(manifest.entityName)}`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/**
 * Audited UI Primitive: CollectionView
 * Powered by TanStack Table; renders columns, sorting, search, state pills, and
 * record creation strictly from ModuleManifest.
 */
export function CollectionView({
  manifest,
  records,
  selectedRecordId,
  actor,
  isCreating,
  onSelectRecord,
  onCreateRecord,
}: CollectionViewProps) {
  const [search, setSearch] = useState("");
  const [stateFilter, setStateFilter] = useState<string>("all");
  const [sorting, setSorting] = useState<SortingState>([]);
  const [createOpen, setCreateOpen] = useState(false);

  const fieldMap = useMemo(
    () => new Map(manifest.fields.map((f) => [f.name, f])),
    [manifest.fields],
  );

  const canCreate = manifest.roles
    .filter((r) => r.permissions.includes("create"))
    .some((r) => actor.roles.includes(r.id));

  const filteredRecords = useMemo(() => {
    const query = search.trim().toLowerCase();
    return records.filter((rec) => {
      if (stateFilter !== "all" && rec.state !== stateFilter) return false;
      if (!query) return true;
      return manifest.surfaces.web.collection.searchableFields.some((fieldName) => {
        const val = rec.data[fieldName];
        return val !== undefined && String(val).toLowerCase().includes(query);
      });
    });
  }, [records, search, stateFilter, manifest.surfaces.web.collection.searchableFields]);

  const columns = useMemo<ColumnDef<RecordDto>[]>(() => {
    return manifest.surfaces.web.collection.columns.map((colKey) => {
      if (colKey === "state") {
        return {
          id: "state",
          accessorKey: "state",
          header: "Status",
          cell: ({ row }) => (
            <StateBadge
              stateDef={getStateDefinition(manifest, row.original.state)}
              fallback={row.original.state}
            />
          ),
        };
      }
      const field = fieldMap.get(colKey);
      return {
        id: colKey,
        accessorFn: (row) => row.data[colKey],
        header: field?.label ?? colKey,
        meta: { isNumeric: field?.type === "money" || field?.type === "integer" },
        cell: ({ getValue }) => renderCellValue(field, getValue()),
      };
    });
  }, [manifest, fieldMap]);

  const table = useReactTable({
    data: filteredRecords,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  return (
    <div className="rounded-xl border border-stone-200/90 bg-white shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 px-4 py-3">
        <div className="relative min-w-[220px] flex-1 max-w-sm">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-stone-400" />
          <input
            id="collection-search-input"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={`Search ${manifest.surfaces.web.collection.title.toLowerCase()}...`}
            className="w-full rounded-md border border-stone-200 bg-stone-50/70 py-1.5 pr-3 pl-8 text-xs text-stone-900 placeholder:text-stone-400 focus:border-stone-900 focus:bg-white focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setStateFilter("all")}
            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
              stateFilter === "all"
                ? "bg-stone-900 text-white"
                : "text-stone-600 hover:bg-stone-100"
            }`}
          >
            All ({records.length})
          </button>
          {manifest.states.map((st) => {
            const count = records.filter((r) => r.state === st.id).length;
            return (
              <button
                key={st.id}
                type="button"
                onClick={() => setStateFilter(st.id)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  stateFilter === st.id
                    ? "bg-stone-900 text-white"
                    : "text-stone-600 hover:bg-stone-100"
                }`}
              >
                {st.label} ({count})
              </button>
            );
          })}

          <button
            id="new-record-btn"
            type="button"
            onClick={() => setCreateOpen(true)}
            title={
              canCreate
                ? `Create a new ${manifest.entityName}`
                : "Current role lacks create permission (clicking tests kernel RBAC)"
            }
            className={`ml-1 inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              canCreate
                ? "bg-stone-900 text-white hover:bg-stone-800"
                : "border border-dashed border-stone-300 bg-stone-50 text-stone-500 hover:border-rose-300"
            }`}
          >
            <Plus className="h-3.5 w-3.5" />
            New {formatEntityLabel(manifest.entityName)}
          </button>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            {table.getHeaderGroups().map((headerGroup) => (
              <tr
                key={headerGroup.id}
                className="border-b border-stone-200 bg-stone-50/70 text-[11px] font-medium tracking-wider text-stone-500 uppercase"
              >
                {headerGroup.headers.map((header) => {
                  const isNumeric = (
                    header.column.columnDef.meta as { isNumeric?: boolean } | undefined
                  )?.isNumeric;
                  return (
                    <th key={header.id} className={`px-4 py-2.5 ${isNumeric ? "text-right" : ""}`}>
                      <button
                        type="button"
                        onClick={header.column.getToggleSortingHandler()}
                        className={`inline-flex items-center gap-1 hover:text-stone-900 ${
                          isNumeric ? "flex-row-reverse" : ""
                        }`}
                      >
                        {flexRender(header.column.columnDef.header, header.getContext())}
                        <ArrowUpDown className="h-3 w-3 opacity-40" />
                      </button>
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody className="divide-y divide-stone-100">
            {table.getRowModel().rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="px-4 py-10 text-center text-stone-400">
                  No matching {manifest.surfaces.web.collection.title.toLowerCase()} found.
                </td>
              </tr>
            ) : (
              table.getRowModel().rows.map((row) => {
                const isSelected = row.original.id === selectedRecordId;
                return (
                  <tr
                    key={row.id}
                    tabIndex={0}
                    onClick={() => onSelectRecord(row.original.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onSelectRecord(row.original.id);
                      }
                    }}
                    className={`cursor-pointer transition-colors focus:bg-stone-100 focus:outline-none ${
                      isSelected ? "bg-stone-100/90" : "hover:bg-stone-50/80"
                    }`}
                  >
                    {row.getVisibleCells().map((cell) => {
                      const isNumeric = (
                        cell.column.columnDef.meta as { isNumeric?: boolean } | undefined
                      )?.isNumeric;
                      return (
                        <td key={cell.id} className={`px-4 py-3 ${isNumeric ? "text-right" : ""}`}>
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </td>
                      );
                    })}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {createOpen && (
        <CreateRecordModal
          manifest={manifest}
          isCreating={isCreating}
          onClose={() => setCreateOpen(false)}
          onSubmit={onCreateRecord}
        />
      )}
    </div>
  );
}
