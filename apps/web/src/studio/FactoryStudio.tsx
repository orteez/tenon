import {
  type AccountDefinition,
  type FieldDefinition,
  type LedgerAmountSource,
  type LineItemRow,
  type ModuleManifest,
  ModuleManifestSchema,
  type RecordData,
  type RecordLines,
  type RoleDefinition,
  type StateDefinition,
  type TransitionGuard,
  computeDerivedFields,
  formatMoneyCents,
  getStateDefinition,
} from "@tenon/manifest-sdk";
import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  Braces,
  CheckCircle2,
  Eye,
  GitBranch,
  Lock,
  RotateCcw,
  Shield,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { ActorIdentity, RecordDto } from "../lib/api.js";
import { CollectionView, MetricStrip, StateBadge } from "../primitives/index.js";

export interface FactoryStudioProps {
  manifests: readonly ModuleManifest[];
}

type StudioTab = "blueprint" | "preview";

interface ValidationIssue {
  key: string;
  path: string;
  message: string;
}

type ParseState =
  | { ok: true; manifest: ModuleManifest; issues: readonly ValidationIssue[]; isValidJson: true }
  | {
      ok: false;
      manifest: null;
      issues: readonly ValidationIssue[];
      isValidJson: boolean;
    };

const SANDBOX_ACTOR: ActorIdentity = {
  id: "actor_studio_sandbox",
  name: "Studio Sandbox",
  title: "Read-only manifest preview",
  roles: [],
};

const SAMPLE_VENDORS = ["Helios Precision Supply", "Nordic Industrial Works"] as const;
const SAMPLE_CUSTOMERS = ["Meridian Logistics AG", "Kestrel Manufacturing"] as const;
const SAMPLE_PEOPLE = ["Clara Lindqvist", "Marcus Vance"] as const;
const SAMPLE_EMAILS = ["ap@helios-supply.example", "billing@nordic-works.example"] as const;
const SAMPLE_DATES = ["2026-12-28", "2027-01-14"] as const;
const SAMPLE_DATETIMES = ["2026-12-17T14:30:00.000Z", "2026-12-18T09:15:00.000Z"] as const;
const SAMPLE_NOTES = [
  "Standard Q4 replenishment verified against safety stock thresholds.",
  "Priority fulfillment scheduled for primary distribution hub.",
] as const;
const SAMPLE_LINE_DESCRIPTIONS = [
  "Precision Bearing Assembly",
  "CNC Machined Aluminum Housing",
  "Industrial Pressure Sensor",
  "Modular Servo Controller",
] as const;

function incrementTrailingNumber(template: string, offset: number): string {
  const match = /^(.*?)(\d+)$/.exec(template.trim());
  if (!match) {
    return `${template}-${offset + 1}`;
  }
  const prefix = match[1] ?? "";
  const digits = match[2] ?? "1";
  const nextVal = Number.parseInt(digits, 10) + offset;
  return `${prefix}${String(nextVal).padStart(digits.length, "0")}`;
}

function synthesizeStringField(field: FieldDefinition, recIdx: number): string {
  const lower = field.name.toLowerCase();
  if (field.placeholder) {
    if (/\d+$/.test(field.placeholder.trim())) {
      return incrementTrailingNumber(field.placeholder, recIdx);
    }
    if (recIdx === 0 && !lower.includes("note")) {
      return field.placeholder;
    }
  }
  if (lower.includes("vendor") || lower.includes("supplier")) {
    return SAMPLE_VENDORS[recIdx % SAMPLE_VENDORS.length] ?? "Acme Supply Co.";
  }
  if (lower.includes("customer") || lower.includes("client") || lower.includes("account")) {
    return SAMPLE_CUSTOMERS[recIdx % SAMPLE_CUSTOMERS.length] ?? "Meridian Logistics AG";
  }
  if (
    lower.includes("employee") ||
    lower.includes("owner") ||
    lower.includes("buyer") ||
    lower.includes("requester")
  ) {
    return SAMPLE_PEOPLE[recIdx % SAMPLE_PEOPLE.length] ?? "Clara Lindqvist";
  }
  if (lower.includes("email")) {
    return SAMPLE_EMAILS[recIdx % SAMPLE_EMAILS.length] ?? "ops@tenon.example";
  }
  if (lower.includes("number") || lower.includes("code") || lower.includes("ref")) {
    const prefix = field.name.slice(0, 3).toUpperCase();
    return `${prefix}-2026-000${recIdx + 1}`;
  }
  if (typeof field.defaultValue === "string" && field.defaultValue.length > 0) {
    return field.defaultValue;
  }
  return `${field.label} ${recIdx + 1}`;
}

function pickSampleStates(manifest: ModuleManifest): [string, string] {
  const states = manifest.states;
  const fallback = states[0]?.id ?? "draft";
  const initialState = states.find((s) => s.initial)?.id ?? fallback;

  // Prefer states referenced by metrics so MetricStrip renders meaningful live KPIs
  const metricFilteredStates: string[] = [];
  for (const metric of manifest.surfaces.web.collection.metrics) {
    if (metric.filterStates) {
      for (const st of metric.filterStates) {
        if (states.some((s) => s.id === st) && !metricFilteredStates.includes(st)) {
          metricFilteredStates.push(st);
        }
      }
    }
  }

  const primaryState =
    metricFilteredStates.find((st) => st !== initialState) ??
    states.find((s) => !s.initial && !s.terminal)?.id ??
    initialState;

  const secondaryState =
    metricFilteredStates.find((st) => st !== primaryState) ??
    states.find((s) => s.terminal && s.tone === "success" && s.id !== primaryState)?.id ??
    states.find((s) => s.id !== primaryState)?.id ??
    primaryState;

  return [primaryState, secondaryState];
}

function synthesizeSampleRecords(manifest: ModuleManifest): RecordDto[] {
  const [firstState, secondState] = pickSampleStates(manifest);
  const sampleStates = [firstState, secondState] as const;

  return sampleStates.map((stateId, recIdx) => {
    const rawLines: RecordLines = {};
    for (const rel of manifest.relations) {
      if (rel.kind !== "line_items" || !rel.lineFields) continue;
      const rowCount = recIdx === 0 ? 2 : 1;
      const rows: LineItemRow[] = [];

      for (let rowIdx = 0; rowIdx < rowCount; rowIdx += 1) {
        const row: LineItemRow = { id: `${rel.name}_preview_${recIdx + 1}_${rowIdx + 1}` };
        const globalRow = recIdx * 2 + rowIdx;

        for (const lf of rel.lineFields) {
          if (lf.computed) continue;
          const lower = lf.name.toLowerCase();
          switch (lf.type) {
            case "string": {
              if (lower.includes("sku") || lower.includes("code")) {
                row[lf.name] = `SKU-${1040 + globalRow * 17}`;
              } else if (
                lower.includes("desc") ||
                lower.includes("name") ||
                lower.includes("item")
              ) {
                row[lf.name] =
                  SAMPLE_LINE_DESCRIPTIONS[globalRow % SAMPLE_LINE_DESCRIPTIONS.length] ??
                  `${lf.label} ${rowIdx + 1}`;
              } else if (typeof lf.defaultValue === "string") {
                row[lf.name] = lf.defaultValue;
              } else {
                row[lf.name] = `${lf.label} ${rowIdx + 1}`;
              }
              break;
            }
            case "integer": {
              const baseQty = [6, 4, 10][globalRow % 3] ?? 5;
              row[lf.name] = Math.max(lf.min ?? 1, baseQty);
              break;
            }
            case "money": {
              const basePrice = [145000, 82500, 196000][globalRow % 3] ?? 100000;
              row[lf.name] = Math.max(lf.min ?? 100, basePrice);
              break;
            }
            case "enum": {
              const enumVals = lf.enumValues ?? [];
              row[lf.name] =
                enumVals[globalRow % Math.max(enumVals.length, 1)] ?? lf.defaultValue ?? "STANDARD";
              break;
            }
            case "boolean": {
              row[lf.name] = globalRow % 2 === 0;
              break;
            }
          }
        }
        rows.push(row);
      }
      rawLines[rel.name] = rows;
    }

    const rawData: RecordData = {};
    for (const field of manifest.fields) {
      if (field.computed) continue;
      switch (field.type) {
        case "string":
          rawData[field.name] = synthesizeStringField(field, recIdx);
          break;
        case "text":
          rawData[field.name] =
            SAMPLE_NOTES[recIdx % SAMPLE_NOTES.length] ?? `Sample ${field.label}`;
          break;
        case "reference": {
          if (field.placeholder && /\d+$/.test(field.placeholder.trim())) {
            rawData[field.name] = incrementTrailingNumber(field.placeholder, recIdx);
          } else {
            const prefix = (field.referenceTarget ?? field.name).slice(0, 4).toUpperCase();
            rawData[field.name] = `${prefix}-${101 + recIdx}`;
          }
          break;
        }
        case "enum": {
          const vals = field.enumValues ?? [];
          if (vals.length > 0) {
            rawData[field.name] = vals[recIdx % vals.length] ?? vals[0];
          } else if (field.defaultValue !== undefined) {
            rawData[field.name] = field.defaultValue;
          }
          break;
        }
        case "integer":
          rawData[field.name] =
            typeof field.defaultValue === "number" ? field.defaultValue + recIdx : (recIdx + 1) * 5;
          break;
        case "money":
          rawData[field.name] =
            typeof field.defaultValue === "number"
              ? field.defaultValue
              : recIdx === 0
                ? 485000
                : 219500;
          break;
        case "boolean":
          rawData[field.name] = recIdx === 0;
          break;
        case "date":
          rawData[field.name] = SAMPLE_DATES[recIdx % SAMPLE_DATES.length] ?? "2026-12-28";
          break;
        case "datetime":
          rawData[field.name] =
            SAMPLE_DATETIMES[recIdx % SAMPLE_DATETIMES.length] ?? "2026-12-17T14:30:00.000Z";
          break;
      }
    }

    const derived = computeDerivedFields(manifest, rawData, rawLines);

    return {
      id: `preview_${manifest.id}_${recIdx + 1}`,
      moduleId: manifest.id,
      state: stateId,
      data: derived.data,
      lines: derived.lines,
      version: recIdx + 1,
      createdBy: "actor_studio_sandbox",
      updatedBy: "actor_studio_sandbox",
      createdAt: recIdx === 0 ? "2026-12-15T10:00:00.000Z" : "2026-12-17T15:00:00.000Z",
      updatedAt: recIdx === 0 ? "2026-12-16T11:30:00.000Z" : "2026-12-17T16:45:00.000Z",
    };
  });
}

function formatGuardExpression(guard: TransitionGuard): string {
  switch (guard.type) {
    case "non_empty_lines":
      return `non_empty_lines(${guard.relation})`;
    case "field_present":
      return `field_present(${guard.field})`;
    case "field_positive":
      return `field_positive(${guard.field} > 0)`;
    case "field_range": {
      const bounds: string[] = [];
      if (guard.min !== undefined) bounds.push(`min=${guard.min}`);
      if (guard.max !== undefined) bounds.push(`max=${guard.max}`);
      return `field_range(${guard.field}${bounds.length > 0 ? `, ${bounds.join(", ")}` : ""})`;
    }
    case "field_equals":
      return `field_equals(${guard.field} === ${JSON.stringify(guard.value)})`;
  }
}

function formatAmountSource(amount: LedgerAmountSource): string {
  switch (amount.kind) {
    case "field":
      return `field:${amount.field}`;
    case "line_sum":
      return `sum(${amount.relation}.${amount.field})`;
    case "constant":
      return `constant(${formatMoneyCents(amount.cents)})`;
    case "straight_line":
      return amount.installmentsField
        ? `straight_line(${amount.totalField} / ${amount.installmentsField})`
        : `straight_line(${amount.totalField}, ${amount.startField} → ${amount.endField})`;
  }
}

function parseManifestText(text: string): ParseState {
  if (text.trim().length === 0) {
    return {
      ok: false,
      manifest: null,
      isValidJson: false,
      issues: [
        {
          key: "empty-json",
          path: "(root)",
          message: "Manifest JSON cannot be empty.",
        },
      ],
    };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text);
  } catch (err) {
    return {
      ok: false,
      manifest: null,
      isValidJson: false,
      issues: [
        {
          key: "json-syntax",
          path: "JSON",
          message: err instanceof Error ? err.message : "Invalid JSON syntax.",
        },
      ],
    };
  }

  const result = ModuleManifestSchema.safeParse(parsedJson);
  if (result.success) {
    return {
      ok: true,
      manifest: result.data,
      isValidJson: true,
      issues: [],
    };
  }

  const seenCounts = new Map<string, number>();
  const issues: ValidationIssue[] = result.error.issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
    const baseKey = `${path}::${issue.message}`;
    const nextCount = (seenCounts.get(baseKey) ?? 0) + 1;
    seenCounts.set(baseKey, nextCount);
    return {
      key: `${baseKey}#${nextCount}`,
      path,
      message: issue.message,
    };
  });

  return {
    ok: false,
    manifest: null,
    isValidJson: true,
    issues,
  };
}

function StateBlueprintSection({ manifest }: { manifest: ModuleManifest }) {
  const accountMap = useMemo(() => {
    const map = new Map<string, AccountDefinition>();
    for (const acct of manifest.chartOfAccounts) {
      map.set(acct.code, acct);
    }
    return map;
  }, [manifest.chartOfAccounts]);

  const roleMap = useMemo(() => {
    const map = new Map<string, RoleDefinition>();
    for (const role of manifest.roles) {
      map.set(role.id, role);
    }
    return map;
  }, [manifest.roles]);

  const outgoingByState = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const tr of manifest.transitions) {
      for (const fromId of tr.from) {
        const list = map.get(fromId) ?? [];
        if (!list.includes(tr.to)) {
          list.push(tr.to);
        }
        map.set(fromId, list);
      }
    }
    return map;
  }, [manifest.transitions]);

  const totalLedgerHooks = useMemo(
    () => manifest.transitions.reduce((sum, tr) => sum + tr.ledgerHooks.length, 0),
    [manifest.transitions],
  );

  return (
    <div className="space-y-5">
      {/* Compact Architecture Summary Strip */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <div className="rounded-lg border border-stone-200 bg-stone-50/70 px-3 py-2">
          <div className="text-[10px] font-semibold tracking-wider text-stone-400 uppercase">
            Entity / Table
          </div>
          <div className="mt-0.5 truncate font-mono text-xs font-semibold text-stone-900">
            {manifest.entityName}
          </div>
          <div className="truncate font-mono text-[10px] text-stone-500">{manifest.tableName}</div>
        </div>
        <div className="rounded-lg border border-stone-200 bg-stone-50/70 px-3 py-2">
          <div className="text-[10px] font-semibold tracking-wider text-stone-400 uppercase">
            States
          </div>
          <div className="mt-0.5 font-mono text-lg font-semibold text-stone-900 tabular-nums">
            {manifest.states.length}
          </div>
          <div className="text-[10px] text-stone-500 tabular-nums">
            {manifest.states.filter((s) => s.terminal).length} terminal
          </div>
        </div>
        <div className="rounded-lg border border-stone-200 bg-stone-50/70 px-3 py-2">
          <div className="text-[10px] font-semibold tracking-wider text-stone-400 uppercase">
            Transitions
          </div>
          <div className="mt-0.5 font-mono text-lg font-semibold text-stone-900 tabular-nums">
            {manifest.transitions.length}
          </div>
          <div className="text-[10px] text-stone-500 tabular-nums">
            {manifest.roles.length} RBAC roles
          </div>
        </div>
        <div className="rounded-lg border border-stone-200 bg-stone-50/70 px-3 py-2">
          <div className="text-[10px] font-semibold tracking-wider text-stone-400 uppercase">
            GL Hooks
          </div>
          <div className="mt-0.5 font-mono text-lg font-semibold text-stone-900 tabular-nums">
            {totalLedgerHooks}
          </div>
          <div className="text-[10px] text-stone-500 tabular-nums">
            {manifest.chartOfAccounts.length} GL accounts
          </div>
        </div>
      </div>

      {/* State Machine Nodes */}
      <section aria-label="State machine states" className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-[11px] font-semibold tracking-wider text-stone-600 uppercase">
            State Machine Nodes ({manifest.states.length})
          </h3>
          <span className="font-mono text-[10px] text-stone-400">
            Initial → Active → Terminal lifecycle
          </span>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {manifest.states.map((st: StateDefinition) => {
            const targets = outgoingByState.get(st.id) ?? [];
            const isEditable = st.editableFields.length > 0 || st.editableRelations.length > 0;
            return (
              <div
                key={st.id}
                className="flex min-w-0 flex-col justify-between rounded-lg border border-stone-200 bg-white p-3"
              >
                <div className="min-w-0">
                  <div className="flex min-w-0 items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0">
                        <StateBadge stateDef={st} fallback={st.id} />
                      </span>
                      <span
                        className="min-w-0 truncate font-mono text-[11px] text-stone-400"
                        title={st.id}
                      >
                        {st.id}
                      </span>
                    </div>
                    {(st.initial || st.terminal) && (
                      <div className="flex shrink-0 items-center gap-1">
                        {st.initial && (
                          <span className="rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-800 uppercase">
                            Initial
                          </span>
                        )}
                        {st.terminal && (
                          <span className="inline-flex items-center gap-1 rounded border border-stone-300 bg-stone-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-stone-700 uppercase">
                            <Lock className="h-2.5 w-2.5" />
                            Terminal
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {st.description && (
                    <p className="mt-1.5 text-xs leading-relaxed text-stone-600">
                      {st.description}
                    </p>
                  )}
                </div>

                <div className="mt-2.5 space-y-1.5 border-t border-stone-100 pt-2">
                  {isEditable ? (
                    <div className="space-y-1">
                      {st.editableFields.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="text-[10px] font-medium text-stone-400 uppercase">
                            Editable:
                          </span>
                          {st.editableFields.map((fieldName) => (
                            <span
                              key={fieldName}
                              className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-[10px] text-stone-700"
                            >
                              {fieldName}
                            </span>
                          ))}
                        </div>
                      )}
                      {st.editableRelations.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="text-[10px] font-medium text-stone-400 uppercase">
                            Lines:
                          </span>
                          {st.editableRelations.map((relName) => (
                            <span
                              key={relName}
                              className="rounded bg-amber-50 px-1.5 py-0.5 font-mono text-[10px] text-amber-800"
                            >
                              {relName}[]
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="text-[11px] text-stone-400">
                      Read-only state (0 editable fields)
                    </div>
                  )}

                  {targets.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1 text-[11px] text-stone-500">
                      <ArrowRight className="h-3 w-3 text-stone-400" />
                      {targets.map((targetId) => (
                        <span
                          key={targetId}
                          className="rounded border border-stone-200 bg-stone-50 px-1.5 py-0.2 font-mono text-[10px] text-stone-700"
                        >
                          {targetId}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Transitions & Double-Entry GL Hooks */}
      <section aria-label="Transitions and GL hooks" className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-[11px] font-semibold tracking-wider text-stone-600 uppercase">
            Transitions & Double-Entry GL Hooks ({manifest.transitions.length})
          </h3>
        </div>

        <div className="space-y-3">
          {manifest.transitions.map((tr) => {
            const targetStateDef = getStateDefinition(manifest, tr.to);
            return (
              <div key={tr.id} className="rounded-lg border border-stone-200 bg-white p-3.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-stone-900">{tr.label}</span>
                      <span className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-[10px] text-stone-600">
                        {tr.id}
                      </span>
                      {tr.requiresReason && (
                        <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 font-mono text-[10px] text-amber-800">
                          requiresReason
                        </span>
                      )}
                      {tr.requiresApprovalDiff && (
                        <span className="rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 font-mono text-[10px] text-sky-800">
                          approvalDiff
                        </span>
                      )}
                      {tr.ledgerHooks.length > 0 && (
                        <span className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-800">
                          <BookOpen className="h-2.5 w-2.5" />
                          GL Posting ({tr.ledgerHooks.length})
                        </span>
                      )}
                    </div>
                    {tr.description && (
                      <p className="mt-1 text-xs text-stone-500">{tr.description}</p>
                    )}
                  </div>

                  {/* From -> To Graph Edge */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <div className="flex flex-wrap items-center gap-1">
                      {tr.from.map((fromId) => (
                        <StateBadge
                          key={fromId}
                          stateDef={getStateDefinition(manifest, fromId)}
                          fallback={fromId}
                        />
                      ))}
                    </div>
                    <ArrowRight className="h-3.5 w-3.5 text-stone-400" />
                    <StateBadge stateDef={targetStateDef} fallback={tr.to} />
                  </div>
                </div>

                {/* Allowed Roles */}
                <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-stone-100 pt-2.5">
                  <span className="inline-flex items-center gap-1 text-[10px] font-semibold tracking-wider text-stone-400 uppercase">
                    <Shield className="h-3 w-3" />
                    Allowed Roles:
                  </span>
                  {tr.allowedRoles.map((roleId) => {
                    const roleDef = roleMap.get(roleId);
                    return (
                      <span
                        key={roleId}
                        className="rounded border border-stone-200 bg-stone-50 px-1.5 py-0.5 text-[11px] text-stone-700"
                      >
                        {roleDef ? roleDef.label : roleId}{" "}
                        <span className="font-mono text-[10px] text-stone-400">({roleId})</span>
                      </span>
                    );
                  })}
                </div>

                {/* Guards */}
                {tr.guards.length > 0 && (
                  <div className="mt-2.5 rounded-md border border-stone-200/80 bg-stone-50/70 px-3 py-2">
                    <div className="text-[10px] font-semibold tracking-wider text-stone-500 uppercase">
                      Kernel Guards ({tr.guards.length})
                    </div>
                    <ul className="mt-1 space-y-1">
                      {tr.guards.map((guard) => {
                        const expr = formatGuardExpression(guard);
                        return (
                          <li
                            key={`${expr}:${guard.message ?? ""}`}
                            className="flex flex-wrap items-baseline justify-between gap-2 text-xs"
                          >
                            <code className="font-mono text-[11px] text-stone-800">{expr}</code>
                            {guard.message && (
                              <span className="text-[11px] text-stone-500">{guard.message}</span>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}

                {/* Double-Entry GL Hooks */}
                {tr.ledgerHooks.length > 0 && (
                  <div className="mt-2.5 space-y-2">
                    {tr.ledgerHooks.map((hook) => (
                      <div
                        key={hook.id}
                        className="rounded-md border border-emerald-200/80 bg-emerald-50/30 p-2.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <BookOpen className="h-3.5 w-3.5 text-emerald-700" />
                            <span className="font-mono text-[11px] font-semibold text-stone-900">
                              {hook.id}
                            </span>
                            {hook.postingDateField && (
                              <span className="rounded bg-emerald-100/70 px-1.5 py-0.5 font-mono text-[10px] text-emerald-900">
                                date:{hook.postingDateField}
                              </span>
                            )}
                          </div>
                          <span className="font-mono text-[10px] text-stone-500">
                            {hook.descriptionTemplate}
                          </span>
                        </div>
                        <div className="mt-2 divide-y divide-stone-200/60 rounded border border-stone-200/80 bg-white">
                          {hook.entries.map((entry) => {
                            const acct = accountMap.get(entry.accountCode);
                            const amountLabel = formatAmountSource(entry.amount);
                            return (
                              <div
                                key={`${hook.id}:${entry.side}:${entry.accountCode}:${amountLabel}:${entry.memoTemplate ?? ""}`}
                                className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 font-mono text-[11px]"
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span
                                      className={`inline-block w-7 rounded px-1 py-0.5 text-center text-[10px] font-semibold ${
                                        entry.side === "debit"
                                          ? "bg-sky-100 text-sky-800"
                                          : "bg-emerald-100 text-emerald-800"
                                      }`}
                                    >
                                      {entry.side === "debit" ? "DR" : "CR"}
                                    </span>
                                    <span className="font-semibold text-stone-900">
                                      {entry.accountCode}
                                    </span>
                                    {acct && (
                                      <span className="font-sans text-xs text-stone-600">
                                        {acct.name}
                                      </span>
                                    )}
                                  </div>
                                  {entry.memoTemplate && (
                                    <div className="mt-0.5 pl-9 font-mono text-[10px] text-stone-400">
                                      {entry.memoTemplate}
                                    </div>
                                  )}
                                </div>
                                <span className="rounded bg-stone-100 px-1.5 py-0.5 text-[10px] font-medium text-stone-700 tabular-nums">
                                  {amountLabel}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Chart of Accounts Reference */}
      {manifest.chartOfAccounts.length > 0 && (
        <section aria-label="Chart of accounts" className="space-y-2">
          <h3 className="text-[11px] font-semibold tracking-wider text-stone-600 uppercase">
            Declared Chart of Accounts ({manifest.chartOfAccounts.length})
          </h3>
          <div className="overflow-x-auto rounded-lg border border-stone-200 bg-white">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-stone-200 bg-stone-50 text-[10px] font-semibold tracking-wider text-stone-500 uppercase">
                  <th className="px-3 py-2">Code</th>
                  <th className="px-3 py-2">Account Name</th>
                  <th className="px-3 py-2">Type</th>
                  <th className="px-3 py-2">Normal</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {manifest.chartOfAccounts.map((acct) => (
                  <tr key={acct.code}>
                    <td className="px-3 py-2 font-mono font-medium text-stone-900">{acct.code}</td>
                    <td className="px-3 py-2 text-stone-700">{acct.name}</td>
                    <td className="px-3 py-2 font-mono text-[10px] text-stone-500 uppercase">
                      {acct.type}
                    </td>
                    <td className="px-3 py-2 font-mono text-[10px] text-stone-500 uppercase">
                      {acct.normalBalance}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

function LivePrimitivePreviewSection({ manifest }: { manifest: ModuleManifest }) {
  const sampleRecords = useMemo(() => synthesizeSampleRecords(manifest), [manifest]);
  const [selectedPreviewId, setSelectedPreviewId] = useState<string | null>(null);

  const selectedRecord = useMemo(
    () => sampleRecords.find((r) => r.id === selectedPreviewId) ?? null,
    [sampleRecords, selectedPreviewId],
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-stone-200 bg-stone-50/80 px-3.5 py-2 text-xs text-stone-600">
        <div className="flex items-center gap-2">
          <Eye className="h-3.5 w-3.5 text-stone-500" />
          <span>
            Read-only sandbox preview · 2 records synthesized via{" "}
            <code className="rounded bg-stone-200/70 px-1 py-0.5 font-mono text-[11px] text-stone-800">
              computeDerivedFields()
            </code>
          </span>
        </div>
        <span className="font-mono text-[10px] text-stone-500">
          {manifest.surfaces.web.collection.columns.length} cols ·{" "}
          {manifest.surfaces.web.collection.metrics.length} metrics
        </span>
      </div>

      <MetricStrip manifest={manifest} records={sampleRecords} />

      <CollectionView
        key={manifest.id}
        manifest={manifest}
        records={sampleRecords}
        selectedRecordId={selectedRecord?.id ?? null}
        actor={SANDBOX_ACTOR}
        isCreating={false}
        onSelectRecord={(id) => setSelectedPreviewId((prev) => (prev === id ? null : id))}
        onCreateRecord={async () => {
          throw new Error(
            "Read-only sandbox preview — edit the Manifest JSON on the left to update this view live.",
          );
        }}
      />

      {selectedRecord && (
        <div className="rounded-lg border border-stone-200 bg-stone-50/70 p-3.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-semibold tracking-wider text-stone-600 uppercase">
                Synthesized Record Snapshot
              </span>
              <span className="font-mono text-[11px] text-stone-500">{selectedRecord.id}</span>
            </div>
            <button
              type="button"
              onClick={() => setSelectedPreviewId(null)}
              className="rounded border border-stone-200 bg-white px-2 py-0.5 text-[11px] font-medium text-stone-600 hover:bg-stone-100"
            >
              Close
            </button>
          </div>
          <pre className="mt-2 max-h-52 overflow-auto rounded-md border border-stone-200 bg-white p-2.5 font-mono text-[11px] leading-relaxed text-stone-800">
            {JSON.stringify(
              {
                state: selectedRecord.state,
                data: selectedRecord.data,
                lines: selectedRecord.lines,
              },
              null,
              2,
            )}
          </pre>
        </div>
      )}
    </div>
  );
}

/**
 * Interactive Manifest Factory Studio:
 * Split-pane JSON schema editor with live ModuleManifestSchema validation,
 * State Machine & Double-Entry GL Blueprint, and live MetricStrip + CollectionView sandbox.
 */
export function FactoryStudio({ manifests }: FactoryStudioProps) {
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(
    () => manifests[0]?.id ?? "",
  );
  const [editorText, setEditorText] = useState<string>(() =>
    manifests[0] ? JSON.stringify(manifests[0], null, 2) : "",
  );
  const [activeTab, setActiveTab] = useState<StudioTab>("blueprint");
  const [lastValidManifest, setLastValidManifest] = useState<ModuleManifest | null>(
    () => manifests[0] ?? null,
  );

  // Hydrate editor once manifests arrive asynchronously
  useEffect(() => {
    const first = manifests[0];
    if (!selectedTemplateId && first) {
      setSelectedTemplateId(first.id);
      setEditorText(JSON.stringify(first, null, 2));
      setLastValidManifest(first);
    }
  }, [manifests, selectedTemplateId]);

  const activeTemplate = useMemo(
    () => manifests.find((m) => m.id === selectedTemplateId) ?? manifests[0],
    [manifests, selectedTemplateId],
  );

  const formattedTemplate = useMemo(
    () => (activeTemplate ? JSON.stringify(activeTemplate, null, 2) : ""),
    [activeTemplate],
  );

  const isModified = formattedTemplate.length > 0 && editorText !== formattedTemplate;

  const parseState = useMemo(() => parseManifestText(editorText), [editorText]);

  useEffect(() => {
    if (parseState.ok) {
      setLastValidManifest(parseState.manifest);
    }
  }, [parseState]);

  const previewManifest = parseState.ok ? parseState.manifest : lastValidManifest;

  const lineCount = useMemo(
    () => (editorText.length === 0 ? 0 : editorText.split("\n").length),
    [editorText],
  );
  const charCount = editorText.length;

  const handleSelectTemplate = (nextId: string) => {
    setSelectedTemplateId(nextId);
    const nextManifest = manifests.find((m) => m.id === nextId);
    if (nextManifest) {
      setEditorText(JSON.stringify(nextManifest, null, 2));
      setLastValidManifest(nextManifest);
    }
  };

  const handleResetTemplate = () => {
    if (!activeTemplate) return;
    setEditorText(JSON.stringify(activeTemplate, null, 2));
    setLastValidManifest(activeTemplate);
  };

  const handleFormatJson = () => {
    try {
      const parsed: unknown = JSON.parse(editorText);
      setEditorText(JSON.stringify(parsed, null, 2));
    } catch {
      // Button is disabled when JSON syntax is invalid; guard cleanly
    }
  };

  if (manifests.length === 0 && editorText.length === 0) {
    return (
      <div className="rounded-xl border border-stone-200 bg-white p-8 text-center text-xs text-stone-500">
        Loading installed module manifests...
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Studio Control Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-stone-200/90 bg-white px-4 py-3 shadow-2xs">
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2.5">
          <div className="flex min-w-0 max-w-full items-center gap-2">
            <label
              htmlFor="studio-template-select"
              className="text-[11px] font-semibold tracking-wider text-stone-500 uppercase"
            >
              Template
            </label>
            <select
              id="studio-template-select"
              value={activeTemplate?.id ?? ""}
              onChange={(e) => handleSelectTemplate(e.target.value)}
              className="min-w-0 max-w-full truncate rounded-md border border-stone-300 bg-stone-50 px-2.5 py-1.5 text-xs font-medium text-stone-900 focus:border-stone-900 focus:bg-white focus:outline-none"
            >
              {manifests.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} ({m.id} · v{m.version})
                </option>
              ))}
            </select>
          </div>

          <button
            id="studio-reset-template-btn"
            type="button"
            disabled={!activeTemplate}
            onClick={handleResetTemplate}
            className="inline-flex items-center gap-1.5 rounded-md border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-medium text-stone-700 transition-colors hover:bg-stone-50 disabled:opacity-50"
          >
            <RotateCcw className="h-3.5 w-3.5 text-stone-500" />
            Reset Template
          </button>

          {isModified && (
            <span className="rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 font-mono text-[11px] font-medium text-amber-800">
              Modified
            </span>
          )}
        </div>

        {/* Live Validation Status Pill */}
        <div>
          {parseState.ok ? (
            <span
              id="studio-validation-badge"
              className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800"
            >
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
              Valid Manifest
            </span>
          ) : (
            <span
              id="studio-validation-badge"
              className="inline-flex items-center gap-1.5 rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-800 tabular-nums"
            >
              <AlertCircle className="h-3.5 w-3.5 text-rose-600" />
              {parseState.issues.length} Schema{" "}
              {parseState.issues.length === 1 ? "Error" : "Errors"}
            </span>
          )}
        </div>
      </div>

      {/* Split-Pane Studio Workspace */}
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
        {/* Left Pane: Monospace JSON Editor + Zod Diagnostics */}
        <section
          aria-label="Manifest JSON Editor"
          className="flex flex-col overflow-hidden rounded-xl border border-stone-200/90 bg-white shadow-2xs lg:col-span-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 bg-stone-50/70 px-4 py-2.5">
            <div className="flex items-center gap-2">
              <Braces className="h-3.5 w-3.5 text-stone-500" />
              <span className="text-xs font-semibold text-stone-800">Manifest JSON</span>
            </div>

            <div className="flex items-center gap-2.5">
              <span className="font-mono text-[11px] text-stone-500 tabular-nums">
                {lineCount.toLocaleString("en-US")} lines · {charCount.toLocaleString("en-US")}{" "}
                chars
              </span>
              <button
                id="studio-format-json-btn"
                type="button"
                disabled={!parseState.isValidJson}
                onClick={handleFormatJson}
                title={
                  parseState.isValidJson
                    ? "Pretty-print JSON with 2-space indentation"
                    : "Fix JSON syntax errors before formatting"
                }
                className="rounded-md border border-stone-300 bg-white px-2.5 py-1 text-[11px] font-medium text-stone-700 transition-colors hover:bg-stone-100 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Format JSON
              </button>
            </div>
          </div>

          <label htmlFor="studio-manifest-editor" className="sr-only">
            Module Manifest JSON
          </label>
          <textarea
            id="studio-manifest-editor"
            value={editorText}
            onChange={(e) => setEditorText(e.target.value)}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            wrap="off"
            className="min-h-[460px] h-[580px] w-full resize-y bg-stone-50/50 p-4 font-mono text-[11px] leading-relaxed text-stone-900 focus:bg-white focus:outline-none"
          />

          {/* Live Diagnostics Footer */}
          {parseState.ok ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-stone-200 bg-emerald-50/40 px-4 py-2.5 font-mono text-[11px] text-emerald-900">
              <span>
                {parseState.manifest.id}@v{parseState.manifest.version}
              </span>
              <span className="text-emerald-700 tabular-nums">
                {parseState.manifest.fields.length} fields · {parseState.manifest.states.length}{" "}
                states · {parseState.manifest.transitions.length} transitions
              </span>
            </div>
          ) : (
            <div
              role="alert"
              className="max-h-60 overflow-y-auto border-t border-rose-200 bg-rose-50/70 px-4 py-3"
            >
              <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-rose-800 uppercase">
                <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-600" />
                Schema Diagnostics ({parseState.issues.length})
              </div>
              <ul className="mt-2 space-y-1.5">
                {parseState.issues.map((issue) => (
                  <li
                    key={issue.key}
                    className="flex flex-col gap-0.5 rounded-md border border-rose-200/80 bg-white/90 px-2.5 py-1.5 text-xs"
                  >
                    <code className="font-mono text-[11px] font-semibold text-rose-900">
                      {issue.path}
                    </code>
                    <span className="text-[11px] text-rose-800">{issue.message}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>

        {/* Right Pane: State & GL Blueprint + Live Primitive Preview */}
        <section
          aria-label="Manifest Preview"
          className="overflow-hidden rounded-xl border border-stone-200/90 bg-white shadow-2xs lg:col-span-7"
        >
          {/* Tabs Header */}
          <div
            role="tablist"
            aria-label="Studio inspection views"
            className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 bg-stone-50/70 px-4 py-2"
          >
            <div className="flex items-center gap-1">
              <button
                id="studio-tab-blueprint"
                type="button"
                role="tab"
                aria-selected={activeTab === "blueprint"}
                aria-controls="studio-panel-blueprint"
                onClick={() => setActiveTab("blueprint")}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeTab === "blueprint"
                    ? "bg-stone-900 text-white"
                    : "text-stone-600 hover:bg-stone-200/70 hover:text-stone-900"
                }`}
              >
                <GitBranch className="h-3.5 w-3.5" />
                State &amp; GL Blueprint
              </button>
              <button
                id="studio-tab-preview"
                type="button"
                role="tab"
                aria-selected={activeTab === "preview"}
                aria-controls="studio-panel-preview"
                onClick={() => setActiveTab("preview")}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeTab === "preview"
                    ? "bg-stone-900 text-white"
                    : "text-stone-600 hover:bg-stone-200/70 hover:text-stone-900"
                }`}
              >
                <Eye className="h-3.5 w-3.5" />
                Live Primitive Preview
              </button>
            </div>

            {previewManifest && (
              <span className="font-mono text-[11px] text-stone-500">
                {previewManifest.name} v{previewManifest.version}
              </span>
            )}
          </div>

          {/* Stale Snapshot Banner when editor currently has validation errors */}
          {!parseState.ok && previewManifest && (
            <div className="flex items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900">
              <AlertCircle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
              <span>
                Showing last valid manifest snapshot — resolve the{" "}
                <strong className="font-semibold tabular-nums">{parseState.issues.length}</strong>{" "}
                schema {parseState.issues.length === 1 ? "error" : "errors"} on the left to refresh
                live.
              </span>
            </div>
          )}

          {/* Tab Body */}
          <div className="p-4">
            {!previewManifest ? (
              <div className="rounded-lg border border-rose-200 bg-rose-50/50 p-6 text-center text-xs text-rose-800">
                Fix the manifest schema errors in the editor to render the blueprint and live
                primitives.
              </div>
            ) : activeTab === "blueprint" ? (
              <div
                id="studio-panel-blueprint"
                role="tabpanel"
                aria-labelledby="studio-tab-blueprint"
              >
                <StateBlueprintSection manifest={previewManifest} />
              </div>
            ) : (
              <div id="studio-panel-preview" role="tabpanel" aria-labelledby="studio-tab-preview">
                <LivePrimitivePreviewSection manifest={previewManifest} />
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
