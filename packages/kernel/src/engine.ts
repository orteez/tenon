import crypto from "node:crypto";
import {
  type LedgerAmountSource,
  type LedgerPostingHook,
  type ModuleManifest,
  type RecordData,
  type RecordLines,
  type TransitionDefinition,
  buildRecordDataSchema,
  buildRecordLinesSchema,
  computeDerivedFields,
  getInitialState,
  getStateDefinition,
  getTransitionDefinition,
  interpolateTemplate,
} from "@tenon/manifest-sdk";
import { and, desc, eq } from "drizzle-orm";
import type { KernelDatabase, KernelExecutor } from "./db.js";
import {
  ConcurrencyError,
  GuardViolationError,
  InvalidStateTransitionError,
  RecordNotFoundError,
  ValidationError,
} from "./errors.js";
import { type JournalLineInput, type PostedJournalEntry, postJournalEntry } from "./ledger.js";
import { type Actor, assertActorHasPermission, assertActorHasRole } from "./rbac.js";
import {
  type AuditLogRow,
  type ModuleRecordRow,
  type OutboxEventRow,
  auditLogs,
  moduleRecords,
  outboxEvents,
} from "./schema.js";

export interface CreateRecordInput {
  id?: string;
  data: RecordData;
  lines?: RecordLines;
}

export interface UpdateRecordInput {
  data?: Partial<RecordData>;
  lines?: RecordLines;
  expectedVersion?: number;
}

export interface ExecuteTransitionParams {
  recordId: string;
  transitionId: string;
  actor: Actor;
  reason?: string;
  postingDate?: Date;
  expectedVersion?: number;
  idempotencyKey?: string;
}

export interface TransitionResult {
  record: ModuleRecordRow;
  auditLog: AuditLogRow;
  journalEntries: PostedJournalEntry[];
  outboxEvent: OutboxEventRow;
}

function computeFieldDiff(
  before: RecordData,
  after: RecordData,
): Record<string, { before: unknown; after: unknown }> {
  const diff: Record<string, { before: unknown; after: unknown }> = {};
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
      diff[key] = { before: before[key], after: after[key] };
    }
  }
  return diff;
}

function resolveLedgerAmountCents(
  source: LedgerAmountSource,
  data: RecordData,
  lines: RecordLines,
): number {
  switch (source.kind) {
    case "constant":
      return source.cents;
    case "field": {
      const value = data[source.field];
      if (typeof value !== "number" || !Number.isSafeInteger(value)) {
        throw new GuardViolationError(
          `Ledger amount field "${source.field}" must be a safe integer (got ${String(value)})`,
        );
      }
      return value;
    }
    case "line_sum": {
      const rows = lines[source.relation] ?? [];
      let sum = 0;
      for (const row of rows) {
        const val = row[source.field];
        if (typeof val !== "number" || !Number.isSafeInteger(val)) {
          throw new GuardViolationError(
            `Ledger line_sum field "${source.relation}.${source.field}" contains non-integer value`,
          );
        }
        sum += val;
      }
      return sum;
    }
  }
}

export function evaluateTransitionGuards(
  transition: TransitionDefinition,
  data: RecordData,
  lines: RecordLines,
): void {
  for (const guard of transition.guards) {
    switch (guard.type) {
      case "non_empty_lines": {
        const rows = lines[guard.relation] ?? [];
        if (rows.length === 0) {
          throw new GuardViolationError(
            guard.message ??
              `Transition "${transition.id}" requires at least one item in "${guard.relation}"`,
            { guard, transitionId: transition.id },
          );
        }
        break;
      }
      case "field_present": {
        const val = data[guard.field];
        const isEmpty =
          val === undefined || val === null || (typeof val === "string" && val.trim().length === 0);
        if (isEmpty) {
          throw new GuardViolationError(
            guard.message ?? `Transition "${transition.id}" requires "${guard.field}" to be set`,
            { guard, transitionId: transition.id },
          );
        }
        break;
      }
      case "field_positive": {
        const val = data[guard.field];
        if (typeof val !== "number" || !Number.isFinite(val) || val <= 0) {
          throw new GuardViolationError(
            guard.message ?? `Transition "${transition.id}" requires "${guard.field}" > 0`,
            { guard, transitionId: transition.id, value: val },
          );
        }
        break;
      }
      case "field_range": {
        const val = data[guard.field];
        if (typeof val !== "number" || !Number.isFinite(val)) {
          throw new GuardViolationError(guard.message ?? `Field "${guard.field}" must be numeric`, {
            guard,
            transitionId: transition.id,
          });
        }
        if (guard.min !== undefined && val < guard.min) {
          throw new GuardViolationError(
            guard.message ?? `Field "${guard.field}" must be >= ${guard.min}`,
            { guard, transitionId: transition.id, value: val },
          );
        }
        if (guard.max !== undefined && val > guard.max) {
          throw new GuardViolationError(
            guard.message ?? `Field "${guard.field}" must be <= ${guard.max}`,
            { guard, transitionId: transition.id, value: val },
          );
        }
        break;
      }
      case "field_equals": {
        if (data[guard.field] !== guard.value) {
          throw new GuardViolationError(
            guard.message ?? `Field "${guard.field}" must equal "${String(guard.value)}"`,
            { guard, transitionId: transition.id, value: data[guard.field] },
          );
        }
        break;
      }
    }
  }
}

function buildJournalLinesFromHook(
  hook: LedgerPostingHook,
  data: RecordData,
  lines: RecordLines,
  recordId: string,
): JournalLineInput[] {
  return hook.entries.map((entry) => ({
    accountCode: entry.accountCode,
    side: entry.side,
    amountCents: resolveLedgerAmountCents(entry.amount, data, lines),
    memo: entry.memoTemplate
      ? interpolateTemplate(entry.memoTemplate, data, { recordId })
      : undefined,
  }));
}

export async function createRecord(
  db: KernelDatabase,
  manifest: ModuleManifest,
  input: CreateRecordInput,
  actor: Actor,
): Promise<{ record: ModuleRecordRow; auditLog: AuditLogRow }> {
  assertActorHasPermission(manifest, actor, "create");

  const dataSchema = buildRecordDataSchema(manifest);
  const linesSchema = buildRecordLinesSchema(manifest);

  const computed = computeDerivedFields(manifest, input.data, input.lines ?? {});

  const parsedLines = linesSchema.safeParse(computed.lines);
  if (!parsedLines.success) {
    throw new ValidationError(`Invalid line items for module "${manifest.id}"`, {
      issues: parsedLines.error.issues,
    });
  }

  const parsedData = dataSchema.safeParse(computed.data);
  if (!parsedData.success) {
    throw new ValidationError(`Invalid record data for module "${manifest.id}"`, {
      issues: parsedData.error.issues,
    });
  }

  const initialState = getInitialState(manifest);
  const recordId = input.id ?? `${manifest.id}_${crypto.randomUUID()}`;
  const now = new Date();

  return db.transaction(async (tx) => {
    const inserted = await tx
      .insert(moduleRecords)
      .values({
        id: recordId,
        moduleId: manifest.id,
        state: initialState.id,
        data: parsedData.data,
        lines: parsedLines.data as RecordLines,
        version: 1,
        createdBy: actor.id,
        updatedBy: actor.id,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    const record = inserted[0];
    if (!record) {
      throw new ValidationError("Failed to create record");
    }

    const auditInserted = await tx
      .insert(auditLogs)
      .values({
        id: `aud_${crypto.randomUUID()}`,
        moduleId: manifest.id,
        recordId: record.id,
        action: "create",
        toState: initialState.id,
        actorId: actor.id,
        actorRoles: actor.roles,
        diff: null,
        createdAt: now,
      })
      .returning();

    const auditLog = auditInserted[0];
    if (!auditLog) {
      throw new ValidationError("Failed to write audit log on create");
    }

    return { record, auditLog };
  });
}

export async function updateRecord(
  db: KernelDatabase,
  manifest: ModuleManifest,
  recordId: string,
  patch: UpdateRecordInput,
  actor: Actor,
): Promise<{ record: ModuleRecordRow; auditLog: AuditLogRow }> {
  assertActorHasPermission(manifest, actor, "update");

  return db.transaction(async (tx) => {
    const existingRows = await tx
      .select()
      .from(moduleRecords)
      .where(and(eq(moduleRecords.id, recordId), eq(moduleRecords.moduleId, manifest.id)))
      .limit(1);

    const current = existingRows[0];
    if (!current) {
      throw new RecordNotFoundError(`Record "${recordId}" not found in module "${manifest.id}"`);
    }

    if (patch.expectedVersion !== undefined && current.version !== patch.expectedVersion) {
      throw new ConcurrencyError(
        `Version conflict on record "${recordId}": expected ${patch.expectedVersion}, found ${current.version}`,
      );
    }

    const stateDef = getStateDefinition(manifest, current.state);
    if (!stateDef) {
      throw new InvalidStateTransitionError(
        `Record "${recordId}" is in unknown state "${current.state}"`,
      );
    }
    if (stateDef.terminal) {
      throw new InvalidStateTransitionError(
        `Record "${recordId}" is in terminal state "${current.state}" and cannot be edited`,
      );
    }

    const editableFieldSet = new Set(stateDef.editableFields);
    const editableRelSet = new Set(stateDef.editableRelations);

    if (patch.data) {
      for (const key of Object.keys(patch.data)) {
        if (!editableFieldSet.has(key)) {
          throw new InvalidStateTransitionError(
            `Field "${key}" cannot be edited while record is in state "${current.state}"`,
            { field: key, state: current.state, editableFields: stateDef.editableFields },
          );
        }
      }
    }

    if (patch.lines) {
      for (const relName of Object.keys(patch.lines)) {
        if (!editableRelSet.has(relName)) {
          throw new InvalidStateTransitionError(
            `Relation "${relName}" cannot be edited while record is in state "${current.state}"`,
            { relation: relName, state: current.state },
          );
        }
      }
    }

    const mergedData: RecordData = {
      ...current.data,
      ...(patch.data ?? {}),
    };
    const mergedLines: RecordLines = {
      ...current.lines,
      ...(patch.lines ?? {}),
    };

    const computed = computeDerivedFields(manifest, mergedData, mergedLines);
    const dataSchema = buildRecordDataSchema(manifest);
    const linesSchema = buildRecordLinesSchema(manifest);

    const parsedLines = linesSchema.safeParse(computed.lines);
    if (!parsedLines.success) {
      throw new ValidationError(`Invalid line items for module "${manifest.id}"`, {
        issues: parsedLines.error.issues,
      });
    }
    const parsedData = dataSchema.safeParse(computed.data);
    if (!parsedData.success) {
      throw new ValidationError(`Invalid record data for module "${manifest.id}"`, {
        issues: parsedData.error.issues,
      });
    }

    const now = new Date();
    const diff = computeFieldDiff(current.data, parsedData.data);
    const updatedRows = await tx
      .update(moduleRecords)
      .set({
        data: parsedData.data,
        lines: parsedLines.data as RecordLines,
        version: current.version + 1,
        updatedBy: actor.id,
        updatedAt: now,
      })
      .where(and(eq(moduleRecords.id, recordId), eq(moduleRecords.version, current.version)))
      .returning();

    const record = updatedRows[0];
    if (!record) {
      throw new ConcurrencyError(`Concurrent modification detected for record "${recordId}"`);
    }

    const auditRows = await tx
      .insert(auditLogs)
      .values({
        id: `aud_${crypto.randomUUID()}`,
        moduleId: manifest.id,
        recordId: record.id,
        action: "update",
        fromState: current.state,
        toState: current.state,
        actorId: actor.id,
        actorRoles: actor.roles,
        diff: Object.keys(diff).length > 0 ? diff : null,
        createdAt: now,
      })
      .returning();

    const auditLog = auditRows[0];
    if (!auditLog) {
      throw new ValidationError("Failed to write audit log on update");
    }

    return { record, auditLog };
  });
}

/**
 * Immutable kernel state-machine runner.
 * Atomically enforces:
 *  1. Record existence & optimistic concurrency
 *  2. Valid declared state transition (`from` -> `to`)
 *  3. Strict RBAC role membership (`allowedRoles`)
 *  4. Required reason & declarative transition guards
 *  5. Double-entry ledger posting hooks + fiscal period lock checks
 *  6. Version increment + append-only audit log recording
 */
export async function executeTransition(
  db: KernelDatabase,
  manifest: ModuleManifest,
  params: ExecuteTransitionParams,
): Promise<TransitionResult> {
  const transition = getTransitionDefinition(manifest, params.transitionId);
  if (!transition) {
    throw new InvalidStateTransitionError(
      `Transition "${params.transitionId}" is not defined in module "${manifest.id}"`,
      { moduleId: manifest.id, transitionId: params.transitionId },
    );
  }

  // Enforce RBAC strictly before mutating anything
  assertActorHasRole(params.actor, transition.allowedRoles, {
    action: `${manifest.id}:transition:${transition.id}`,
    moduleId: manifest.id,
    transitionId: transition.id,
  });

  return db.transaction(async (tx) => {
    const existingRows = await tx
      .select()
      .from(moduleRecords)
      .where(and(eq(moduleRecords.id, params.recordId), eq(moduleRecords.moduleId, manifest.id)))
      .limit(1);

    const current = existingRows[0];
    if (!current) {
      throw new RecordNotFoundError(
        `Record "${params.recordId}" not found in module "${manifest.id}"`,
      );
    }

    if (params.expectedVersion !== undefined && current.version !== params.expectedVersion) {
      throw new ConcurrencyError(
        `Version conflict on record "${params.recordId}": expected ${params.expectedVersion}, found ${current.version}`,
      );
    }

    if (!transition.from.includes(current.state)) {
      throw new InvalidStateTransitionError(
        `Cannot execute transition "${transition.id}" from state "${current.state}". Allowed source states: [${transition.from.join(", ")}]`,
        {
          recordId: current.id,
          currentState: current.state,
          transitionId: transition.id,
          allowedFrom: transition.from,
        },
      );
    }

    if (transition.requiresReason && (!params.reason || params.reason.trim().length === 0)) {
      throw new GuardViolationError(`Transition "${transition.id}" requires a non-empty reason`, {
        transitionId: transition.id,
      });
    }

    // Re-evaluate derived totals & declarative guards
    const { data, lines } = computeDerivedFields(manifest, current.data, current.lines);
    evaluateTransitionGuards(transition, data, lines);

    const now = new Date();
    const postedEntries: PostedJournalEntry[] = [];

    for (const [hookIdx, hook] of transition.ledgerHooks.entries()) {
      let postingDate = params.postingDate ?? now;
      if (!params.postingDate && hook.postingDateField) {
        const rawDate = data[hook.postingDateField];
        if (typeof rawDate === "string" && rawDate.length > 0) {
          const parsed = new Date(rawDate);
          if (!Number.isNaN(parsed.getTime())) {
            postingDate = parsed;
          }
        }
      }

      const journalLineInputs = buildJournalLinesFromHook(hook, data, lines, current.id);
      const description = interpolateTemplate(hook.descriptionTemplate, data, {
        recordId: current.id,
        transitionId: transition.id,
      });

      const posted = await postJournalEntry(tx, {
        moduleId: manifest.id,
        recordId: current.id,
        transitionId: transition.id,
        postingDate,
        description,
        actorId: params.actor.id,
        idempotencyKey: params.idempotencyKey
          ? `${params.idempotencyKey}:${hook.id}:${hookIdx}`
          : undefined,
        lines: journalLineInputs,
      });
      postedEntries.push(posted);
    }

    const updatedRows = await tx
      .update(moduleRecords)
      .set({
        state: transition.to,
        data,
        lines,
        version: current.version + 1,
        updatedBy: params.actor.id,
        updatedAt: now,
      })
      .where(and(eq(moduleRecords.id, current.id), eq(moduleRecords.version, current.version)))
      .returning();

    const updatedRecord = updatedRows[0];
    if (!updatedRecord) {
      throw new ConcurrencyError(`Concurrent modification detected on record "${current.id}"`);
    }

    const primaryJournalEntryId = postedEntries[0]?.entry.id ?? null;
    const auditInserted = await tx
      .insert(auditLogs)
      .values({
        id: `aud_${crypto.randomUUID()}`,
        moduleId: manifest.id,
        recordId: current.id,
        action: "transition",
        transitionId: transition.id,
        fromState: current.state,
        toState: transition.to,
        actorId: params.actor.id,
        actorRoles: params.actor.roles,
        reason: params.reason?.trim() || null,
        diff: { state: { before: current.state, after: transition.to } },
        journalEntryId: primaryJournalEntryId,
        createdAt: now,
      })
      .returning();

    const auditLog = auditInserted[0];
    if (!auditLog) {
      throw new ValidationError("Failed to record transition audit log");
    }

    const outboxInserted = await tx
      .insert(outboxEvents)
      .values({
        id: `out_${crypto.randomUUID()}`,
        topic: "tenon.transition.executed",
        moduleId: manifest.id,
        recordId: current.id,
        transitionId: transition.id,
        auditLogId: auditLog.id,
        payload: {
          moduleId: manifest.id,
          recordId: current.id,
          transitionId: transition.id,
          fromState: current.state,
          toState: transition.to,
          actorId: params.actor.id,
          journalEntryIds: postedEntries.map((p) => p.entry.id),
        },
        idempotencyKey: params.idempotencyKey
          ? `${params.idempotencyKey}:outbox`
          : `out_${auditLog.id}`,
        status: "pending",
        attempts: 0,
        createdAt: now,
      })
      .returning();

    const outboxEvent = outboxInserted[0];
    if (!outboxEvent) {
      throw new ValidationError("Failed to record transition outbox event");
    }

    return {
      record: updatedRecord,
      auditLog,
      journalEntries: postedEntries,
      outboxEvent,
    };
  });
}

export async function getRecord(
  db: KernelExecutor,
  manifest: ModuleManifest,
  recordId: string,
): Promise<ModuleRecordRow> {
  const rows = await db
    .select()
    .from(moduleRecords)
    .where(and(eq(moduleRecords.id, recordId), eq(moduleRecords.moduleId, manifest.id)))
    .limit(1);
  const found = rows[0];
  if (!found) {
    throw new RecordNotFoundError(`Record "${recordId}" not found in module "${manifest.id}"`);
  }
  return found;
}

export async function listRecords(
  db: KernelExecutor,
  manifest: ModuleManifest,
  actor?: Actor,
): Promise<ModuleRecordRow[]> {
  if (actor) {
    assertActorHasPermission(manifest, actor, "read");
  }
  return db
    .select()
    .from(moduleRecords)
    .where(eq(moduleRecords.moduleId, manifest.id))
    .orderBy(desc(moduleRecords.createdAt));
}

export async function getRecordAuditLogs(
  db: KernelExecutor,
  moduleId: string,
  recordId: string,
): Promise<AuditLogRow[]> {
  return db
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.moduleId, moduleId), eq(auditLogs.recordId, recordId)))
    .orderBy(desc(auditLogs.createdAt));
}
