import { z } from "zod";
import {
  type FieldDefinition,
  type LineFieldDefinition,
  type ModuleManifest,
  type ModuleManifestInput,
  ModuleManifestSchema,
  type StateDefinition,
  type TransitionDefinition,
} from "./schema.js";

export type RecordData = Record<string, unknown>;
export type LineItemRow = Record<string, unknown>;
export type RecordLines = Record<string, LineItemRow[]>;

/**
 * Validates and freezes a ModuleManifest definition at load time.
 */
export function defineModule(input: ModuleManifestInput): ModuleManifest {
  return ModuleManifestSchema.parse(input);
}

export function getInitialState(manifest: ModuleManifest): StateDefinition {
  const state = manifest.states.find((s) => s.initial);
  if (!state) {
    throw new Error(`Manifest "${manifest.id}" has no initial state`);
  }
  return state;
}

export function getStateDefinition(
  manifest: ModuleManifest,
  stateId: string,
): StateDefinition | undefined {
  return manifest.states.find((s) => s.id === stateId);
}

export function getTransitionDefinition(
  manifest: ModuleManifest,
  transitionId: string,
): TransitionDefinition | undefined {
  return manifest.transitions.find((t) => t.id === transitionId);
}

export function getAvailableTransitions(
  manifest: ModuleManifest,
  currentState: string,
  actorRoles?: readonly string[],
): TransitionDefinition[] {
  return manifest.transitions.filter((t) => {
    if (!t.from.includes(currentState)) return false;
    if (!actorRoles) return true;
    return t.allowedRoles.some((role) => actorRoles.includes(role));
  });
}

function buildFieldZodSchema(field: FieldDefinition): z.ZodTypeAny {
  let schema: z.ZodTypeAny;
  switch (field.type) {
    case "string":
    case "text":
    case "reference":
      schema = field.required ? z.string().min(1) : z.string();
      break;
    case "integer":
    case "money":
      schema = z.number().int().finite();
      break;
    case "boolean":
      schema = z.boolean();
      break;
    case "date":
    case "datetime":
      schema = z.string().min(1);
      break;
    case "enum": {
      const values = field.enumValues ?? [];
      if (values.length === 0) {
        schema = z.string();
      } else {
        const [first, ...rest] = values;
        schema = first !== undefined ? z.enum([first, ...rest]) : z.string();
      }
      break;
    }
  }
  if (!field.required || field.computed !== undefined) {
    return schema.optional();
  }
  return schema;
}

function buildLineFieldZodSchema(field: LineFieldDefinition): z.ZodTypeAny {
  let schema: z.ZodTypeAny;
  switch (field.type) {
    case "string":
      schema = field.required ? z.string().min(1) : z.string();
      break;
    case "integer":
    case "money": {
      let num = z.number().int().finite();
      if (field.min !== undefined) {
        num = num.min(field.min);
      }
      schema = num;
      break;
    }
    case "boolean":
      schema = z.boolean();
      break;
    case "enum": {
      const values = field.enumValues ?? [];
      const [first, ...rest] = values;
      schema = first !== undefined ? z.enum([first, ...rest]) : z.string();
      break;
    }
  }
  if (!field.required || field.computed !== undefined) {
    return schema.optional();
  }
  return schema;
}

export function buildRecordDataSchema(manifest: ModuleManifest): z.ZodObject<z.ZodRawShape> {
  const shape: z.ZodRawShape = {};
  for (const field of manifest.fields) {
    shape[field.name] = buildFieldZodSchema(field);
  }
  return z.object(shape).strict();
}

export function buildRecordLinesSchema(manifest: ModuleManifest): z.ZodObject<z.ZodRawShape> {
  const shape: z.ZodRawShape = {};
  for (const rel of manifest.relations) {
    if (rel.kind === "line_items" && rel.lineFields) {
      const lineShape: z.ZodRawShape = {
        id: z.string().min(1).optional(),
      };
      for (const lf of rel.lineFields) {
        lineShape[lf.name] = buildLineFieldZodSchema(lf);
      }
      shape[rel.name] = z.array(z.object(lineShape).strict()).default([]);
    }
  }
  return z.object(shape).strict();
}

/**
 * Applies defaults and deterministically recomputes all computed line fields
 * and computed record fields (e.g. lineTotalCents = quantity * unitPriceCents,
 * totalAmountCents = SUM(items.lineTotalCents)).
 */
export function computeDerivedFields(
  manifest: ModuleManifest,
  rawData: RecordData,
  rawLines: RecordLines,
): { data: RecordData; lines: RecordLines } {
  const lines: RecordLines = {};

  for (const rel of manifest.relations) {
    if (rel.kind !== "line_items" || !rel.lineFields) continue;
    const inputRows = rawLines[rel.name] ?? [];
    lines[rel.name] = inputRows.map((row, idx) => {
      const nextRow: LineItemRow = {
        ...row,
        id: typeof row.id === "string" && row.id.length > 0 ? row.id : `${rel.name}_${idx + 1}`,
      };
      for (const lf of rel.lineFields ?? []) {
        if (nextRow[lf.name] === undefined && lf.defaultValue !== undefined) {
          nextRow[lf.name] = lf.defaultValue;
        }
      }
      for (const lf of rel.lineFields ?? []) {
        if (lf.computed?.kind === "multiply") {
          const left = Number(nextRow[lf.computed.leftField] ?? 0);
          const right = Number(nextRow[lf.computed.rightField] ?? 0);
          const product = Math.trunc(left * right);
          nextRow[lf.name] = Number.isSafeInteger(product) ? product : 0;
        }
      }
      return nextRow;
    });
  }

  const data: RecordData = { ...rawData };
  for (const field of manifest.fields) {
    if (data[field.name] === undefined && field.defaultValue !== undefined) {
      data[field.name] = field.defaultValue;
    }
  }

  for (const field of manifest.fields) {
    if (field.computed?.kind === "line_sum") {
      const relRows = lines[field.computed.relation] ?? [];
      let sum = 0;
      for (const row of relRows) {
        const val = row[field.computed.field];
        if (typeof val === "number" && Number.isFinite(val)) {
          sum += Math.trunc(val);
        }
      }
      data[field.name] = sum;
    }
  }

  return { data, lines };
}

export function interpolateTemplate(
  template: string,
  data: RecordData,
  extra: Record<string, string | number | undefined> = {},
): string {
  return template.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_match, key: string) => {
    if (key in extra && extra[key] !== undefined) {
      return String(extra[key]);
    }
    const value = data[key];
    return value !== undefined && value !== null ? String(value) : "";
  });
}

export function formatMoneyCents(cents: number, currency = "USD"): string {
  const dollars = cents / 100;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(dollars);
}
