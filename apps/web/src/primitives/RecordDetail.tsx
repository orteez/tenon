import {
  type FieldDefinition,
  type LineItemRow,
  type ModuleManifest,
  type RecordData,
  formatMoneyCents,
  getStateDefinition,
} from "@tenon/manifest-sdk";
import { AlertCircle, ArrowLeft, Check, Pencil, X } from "lucide-react";
import { useMemo, useState } from "react";
import type { ActorIdentity, AuditLogDto, JournalEntryDto, RecordDto } from "../lib/api.js";
import { AuditTimeline } from "./AuditTimeline.js";
import { CaptureInput } from "./CaptureInput.js";
import { DiffApprovalCard } from "./DiffApprovalCard.js";
import { LineItemEditor } from "./LineItemEditor.js";
import { StateActionBar } from "./StateActionBar.js";
import { StateBadge } from "./StateBadge.js";

export interface RecordDetailProps {
  manifest: ModuleManifest;
  record: RecordDto;
  auditLogs: readonly AuditLogDto[];
  journalEntries: readonly JournalEntryDto[];
  actor: ActorIdentity;
  isBusy: boolean;
  kernelError: string | null;
  onDismissError: () => void;
  onBack: () => void;
  onUpdateData: (patch: Partial<RecordData>) => void;
  onUpdateLines: (relationName: string, rows: LineItemRow[]) => void;
  onExecuteTransition: (transitionId: string, reason?: string) => void;
}

function formatFieldDisplay(field: FieldDefinition, value: unknown): string {
  if (value === undefined || value === null || value === "") return "—";
  if (field.type === "money") return formatMoneyCents(Number(value));
  return String(value);
}

/**
 * Audited UI Primitive: RecordDetail
 * Dynamically renders record header, StateActionBar, DiffApprovalCard, sectioned fields
 * (with inline edit strictly gated by manifest state.editableFields), LineItemEditor,
 * CaptureInput, and AuditTimeline.
 */
export function RecordDetail({
  manifest,
  record,
  auditLogs,
  journalEntries,
  actor,
  isBusy,
  kernelError,
  onDismissError,
  onBack,
  onUpdateData,
  onUpdateLines,
  onExecuteTransition,
}: RecordDetailProps) {
  const detailHint = manifest.surfaces.web.detail;
  const stateDef = getStateDefinition(manifest, record.state);
  const fieldMap = useMemo(
    () => new Map(manifest.fields.map((f) => [f.name, f])),
    [manifest.fields],
  );

  const [editingField, setEditingField] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");

  const title = String(record.data[detailHint.titleField] ?? record.id);
  const subtitle = detailHint.subtitleField
    ? String(record.data[detailHint.subtitleField] ?? "")
    : undefined;

  const editableFields = new Set(stateDef?.editableFields ?? []);
  const editableRelations = new Set(stateDef?.editableRelations ?? []);

  const lineRelation = detailHint.lineItemRelation
    ? manifest.relations.find((r) => r.name === detailHint.lineItemRelation)
    : undefined;

  const startEdit = (field: FieldDefinition) => {
    setEditingField(field.name);
    setEditValue(String(record.data[field.name] ?? ""));
  };

  const commitEdit = (field: FieldDefinition) => {
    let parsed: unknown = editValue;
    if (field.type === "integer") {
      parsed = Number.parseInt(editValue || "0", 10);
    } else if (field.type === "money") {
      parsed = Math.round(Number.parseFloat(editValue || "0") * 100);
    }
    onUpdateData({ [field.name]: parsed });
    setEditingField(null);
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-stone-200/90 bg-white p-5 shadow-2xs">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <button
              type="button"
              onClick={onBack}
              className="mt-0.5 rounded-md border border-stone-200 p-1.5 text-stone-500 hover:bg-stone-100 hover:text-stone-900"
              title="Back to collection"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="font-mono text-lg font-semibold tracking-tight text-stone-900">
                  {title}
                </h2>
                <StateBadge stateDef={stateDef} fallback={record.state} />
                <span className="font-mono text-[11px] text-stone-400">v{record.version}</span>
              </div>
              {subtitle && <p className="mt-0.5 text-sm text-stone-600">{subtitle}</p>}
              {stateDef?.description && (
                <p className="mt-1 text-xs text-stone-400">{stateDef.description}</p>
              )}
            </div>
          </div>

          <div className="text-right font-mono text-[11px] text-stone-400">
            <div>ID: {record.id}</div>
            <div>Updated by {record.updatedBy}</div>
          </div>
        </div>

        <div className="mt-4 border-t border-stone-100 pt-4">
          <StateActionBar
            manifest={manifest}
            record={record}
            actor={actor}
            isPending={isBusy}
            onExecuteTransition={onExecuteTransition}
          />
        </div>

        {kernelError && (
          <div
            role="alert"
            className="mt-3 flex items-start justify-between gap-2 rounded-lg border border-rose-300 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
              <div>
                <div className="font-semibold">Kernel Rejected Operation</div>
                <div className="mt-0.5 font-mono text-[11px]">{kernelError}</div>
              </div>
            </div>
            <button
              type="button"
              onClick={onDismissError}
              className="rounded p-0.5 text-rose-500 hover:bg-rose-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>

      {detailHint.showDiffApproval && (
        <DiffApprovalCard
          manifest={manifest}
          record={record}
          actor={actor}
          isPending={isBusy}
          onApprove={(transitionId) => onExecuteTransition(transitionId)}
        />
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {detailHint.sections.map((section) => (
          <div
            key={section.id}
            className={`rounded-lg border border-stone-200 bg-white p-4 ${
              section.fields.length === 1 ? "lg:col-span-2" : ""
            }`}
          >
            <h3 className="text-[11px] font-semibold tracking-wider text-stone-500 uppercase">
              {section.title}
            </h3>
            <dl className="mt-3 divide-y divide-stone-100">
              {section.fields.map((fieldName) => {
                const field = fieldMap.get(fieldName);
                if (!field) return null;
                const value = record.data[fieldName];
                const isEditable =
                  !field.readOnly && !field.computed && editableFields.has(field.name);
                const isEditing = editingField === field.name;

                return (
                  <div
                    key={field.name}
                    className="flex items-center justify-between gap-4 py-2.5 text-xs"
                  >
                    <dt className="text-stone-500">{field.label}</dt>
                    <dd className="flex items-center gap-2 text-right">
                      {isEditing ? (
                        <div className="flex items-center gap-1.5">
                          {field.type === "enum" && field.enumValues ? (
                            <select
                              value={editValue}
                              onChange={(e) => setEditValue(e.target.value)}
                              className="rounded border border-stone-300 bg-white px-2 py-1 text-xs focus:border-stone-900 focus:outline-none"
                            >
                              {field.enumValues.map((opt) => (
                                <option key={opt} value={opt}>
                                  {opt}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              type={field.type === "date" ? "date" : "text"}
                              value={editValue}
                              onChange={(e) => setEditValue(e.target.value)}
                              className="w-48 rounded border border-stone-300 bg-white px-2 py-1 text-xs focus:border-stone-900 focus:outline-none"
                            />
                          )}
                          <button
                            type="button"
                            onClick={() => commitEdit(field)}
                            className="rounded bg-stone-900 p-1 text-white hover:bg-stone-800"
                          >
                            <Check className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingField(null)}
                            className="rounded border border-stone-300 p-1 text-stone-600 hover:bg-stone-100"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      ) : (
                        <>
                          <span
                            className={`${
                              field.type === "money" || field.surfaceHint === "monospace"
                                ? "font-mono font-medium tabular-nums"
                                : "font-medium"
                            } text-stone-900`}
                          >
                            {formatFieldDisplay(field, value)}
                          </span>
                          {isEditable && (
                            <button
                              type="button"
                              onClick={() => startEdit(field)}
                              className="rounded p-1 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
                              title={`Edit ${field.label}`}
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                          )}
                        </>
                      )}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </div>
        ))}
      </div>

      {detailHint.showCaptureInput && lineRelation && (
        <CaptureInput
          manifest={manifest}
          record={record}
          editable={editableRelations.has(lineRelation.name)}
          onQuickAddLine={onUpdateLines}
        />
      )}

      {lineRelation && (
        <LineItemEditor
          manifest={manifest}
          record={record}
          relation={lineRelation}
          editable={editableRelations.has(lineRelation.name)}
          isSaving={isBusy}
          onSaveLines={onUpdateLines}
        />
      )}

      {detailHint.showAuditTimeline && (
        <AuditTimeline manifest={manifest} auditLogs={auditLogs} journalEntries={journalEntries} />
      )}
    </div>
  );
}
