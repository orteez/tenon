import type { ModuleManifest, TransitionDefinition } from "@tenon/manifest-sdk";
import { computeDerivedFields } from "@tenon/manifest-sdk";
import { and, asc, eq, inArray, min } from "drizzle-orm";
import type { KernelDatabase } from "./db.js";
import {
  ScheduleCompleteError,
  type StraightLineResolution,
  executeTransition,
  resolveStraightLineStartDate,
  resolveTransitionSchedule,
} from "./engine.js";
import { KernelError, PeriodLockedError, RbacError, RecordNotFoundError } from "./errors.js";
import { resolveOpenPeriodForDate } from "./ledger.js";
import { type Actor, hasAnyRole } from "./rbac.js";
import {
  type ModuleRecordRow,
  fiscalPeriods,
  journalEntries,
  moduleRecords,
  outboxEvents,
} from "./schema.js";

export interface ScheduledRunItem {
  moduleId: string;
  recordId: string;
  transitionId: string;
  journalEntryId: string | null;
  amountCents: number;
  completed: boolean;
}

export type ScheduledRunSkipReason =
  | "already_posted_for_period"
  | "schedule_complete"
  | "not_started"
  | "period_locked"
  | "forbidden"
  | "error";

export interface ScheduledRunSkip {
  moduleId: string;
  recordId: string;
  transitionId: string;
  reason: ScheduledRunSkipReason;
  message?: string;
}

export interface ScheduledRunResult {
  periodId: string;
  dryRun: boolean;
  executed: ScheduledRunItem[];
  skipped: ScheduledRunSkip[];
}

export interface RunScheduledTransitionsParams {
  periodId: string;
  actor: Actor;
  dryRun?: boolean;
}

/** Idempotency key used for one scheduled installment of one record in one fiscal period. */
export function scheduledIdempotencyKey(
  moduleId: string,
  recordId: string,
  transitionId: string,
  periodId: string,
): string {
  return `sched:${moduleId}:${recordId}:${transitionId}:${periodId}`;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function scheduleStartDate(
  manifest: ModuleManifest,
  transition: TransitionDefinition,
  record: ModuleRecordRow,
): Date | null {
  const { data } = computeDerivedFields(manifest, record.data, record.lines);
  let earliest: Date | null = null;
  for (const hook of transition.ledgerHooks) {
    for (const entry of hook.entries) {
      if (entry.amount.kind !== "straight_line") continue;
      const start = resolveStraightLineStartDate(entry.amount, data);
      if (start && (!earliest || start.getTime() < earliest.getTime())) earliest = start;
    }
  }
  return earliest;
}

function skipFromError(
  base: Omit<ScheduledRunSkip, "reason" | "message">,
  err: unknown,
): ScheduledRunSkip {
  const message = err instanceof Error ? err.message : String(err);
  if (err instanceof ScheduleCompleteError)
    return { ...base, reason: "schedule_complete", message };
  if (err instanceof PeriodLockedError) return { ...base, reason: "period_locked", message };
  if (err instanceof RbacError) return { ...base, reason: "forbidden", message };
  if (err instanceof KernelError) {
    return { ...base, reason: "error", message: `${err.code}: ${message}` };
  }
  return { ...base, reason: "error", message };
}

/**
 * Posts one installment of every `schedule`d transition for every record currently in one of
 * the transition's `from` states, for one fiscal period (postingDate = period endDate).
 *
 * - Idempotent per (module, record, transition, period) via `sched:` idempotency keys:
 *   re-runs report `already_posted_for_period`.
 * - Never throws for per-record failures (RBAC, period locks, completed schedules, guard
 *   failures): those are reported in `skipped`. Throws only when the period does not exist.
 * - `dryRun` computes amounts without writing anything.
 * - Deterministic order: moduleId, recordId, transitionId.
 */
export async function runScheduledTransitions(
  db: KernelDatabase,
  manifests: readonly ModuleManifest[],
  params: RunScheduledTransitionsParams,
): Promise<ScheduledRunResult> {
  const dryRun = params.dryRun ?? false;
  const periodRows = await db
    .select()
    .from(fiscalPeriods)
    .where(eq(fiscalPeriods.id, params.periodId))
    .limit(1);
  const period = periodRows[0];
  if (!period) {
    throw new RecordNotFoundError(`Fiscal period "${params.periodId}" not found`, {
      periodId: params.periodId,
    });
  }
  const postingDate = period.endDate;

  const result: ScheduledRunResult = {
    periodId: period.id,
    dryRun,
    executed: [],
    skipped: [],
  };

  // A locked/closed target period (or any locked period overlapping its end date) blocks posting.
  let periodLockMessage: string | null = null;
  if (period.status !== "open") {
    periodLockMessage = `Fiscal period "${period.id}" is ${period.status}`;
  } else {
    try {
      await resolveOpenPeriodForDate(db, postingDate);
    } catch (err) {
      if (!(err instanceof PeriodLockedError)) throw err;
      periodLockMessage = err.message;
    }
  }

  const sortedManifests = [...manifests].sort((a, b) => compareStrings(a.id, b.id));
  for (const manifest of sortedManifests) {
    const scheduled = manifest.transitions
      .filter((t) => t.schedule !== undefined)
      .sort((a, b) => compareStrings(a.id, b.id));
    if (scheduled.length === 0) continue;

    const fromStates = [...new Set(scheduled.flatMap((t) => t.from))];
    const records = await db
      .select()
      .from(moduleRecords)
      .where(and(eq(moduleRecords.moduleId, manifest.id), inArray(moduleRecords.state, fromStates)))
      .orderBy(asc(moduleRecords.id));

    const keys = records.flatMap((r) =>
      scheduled.map((t) => `${scheduledIdempotencyKey(manifest.id, r.id, t.id, period.id)}:outbox`),
    );
    const postedKeys = new Set<string>();
    if (keys.length > 0) {
      const existing = await db
        .select({ key: outboxEvents.idempotencyKey })
        .from(outboxEvents)
        .where(inArray(outboxEvents.idempotencyKey, keys));
      for (const row of existing) postedKeys.add(row.key);
    }

    // Earliest ledger activity per record: installments never post into a period that ends
    // before the record's first posting (e.g. amortizing a prepaid before it was paid).
    const firstPostingByRecord = new Map<string, Date>();
    if (records.length > 0) {
      const rows = await db
        .select({ recordId: journalEntries.recordId, first: min(journalEntries.postingDate) })
        .from(journalEntries)
        .where(
          and(
            eq(journalEntries.moduleId, manifest.id),
            inArray(
              journalEntries.recordId,
              records.map((r) => r.id),
            ),
          ),
        )
        .groupBy(journalEntries.recordId);
      for (const row of rows) {
        if (row.first) firstPostingByRecord.set(row.recordId, new Date(row.first));
      }
    }

    const sortedRecords = [...records].sort((a, b) => compareStrings(a.id, b.id));
    for (const record of sortedRecords) {
      for (const transition of scheduled) {
        if (!transition.from.includes(record.state)) continue;
        const base = { moduleId: manifest.id, recordId: record.id, transitionId: transition.id };
        const key = scheduledIdempotencyKey(manifest.id, record.id, transition.id, period.id);

        if (!hasAnyRole(params.actor, transition.allowedRoles)) {
          result.skipped.push({
            ...base,
            reason: "forbidden",
            message: `Actor "${params.actor.id}" lacks one of [${transition.allowedRoles.join(", ")}]`,
          });
          continue;
        }
        if (postedKeys.has(`${key}:outbox`)) {
          result.skipped.push({ ...base, reason: "already_posted_for_period" });
          continue;
        }

        let start: Date | null;
        try {
          start = scheduleStartDate(manifest, transition, record);
        } catch (err) {
          result.skipped.push(skipFromError(base, err));
          continue;
        }
        if (start && period.endDate.getTime() < start.getTime()) {
          result.skipped.push({
            ...base,
            reason: "not_started",
            message: `Schedule starts ${start.toISOString().slice(0, 10)}, after period end`,
          });
          continue;
        }
        const firstPosting = firstPostingByRecord.get(record.id);
        if (firstPosting && period.endDate.getTime() < firstPosting.getTime()) {
          result.skipped.push({
            ...base,
            reason: "not_started",
            message: `Record's first posting is ${firstPosting.toISOString().slice(0, 10)}, after period end`,
          });
          continue;
        }

        if (periodLockMessage !== null) {
          result.skipped.push({ ...base, reason: "period_locked", message: periodLockMessage });
          continue;
        }

        if (dryRun) {
          let schedule: StraightLineResolution | null;
          try {
            schedule = await resolveTransitionSchedule(db, manifest, transition, record);
          } catch (err) {
            result.skipped.push(skipFromError(base, err));
            continue;
          }
          result.executed.push({
            ...base,
            journalEntryId: null,
            amountCents: schedule?.installmentCents ?? 0,
            completed: schedule?.completes ?? false,
          });
          continue;
        }

        try {
          const executed = await executeTransition(db, manifest, {
            recordId: record.id,
            transitionId: transition.id,
            actor: params.actor,
            reason: `Scheduled ${transition.id} for fiscal period ${period.id}`,
            postingDate,
            idempotencyKey: key,
          });
          const firstEntry = executed.journalEntries[0];
          const fallbackAmount =
            firstEntry?.lines
              .filter((l) => l.side === "debit")
              .reduce((sum, l) => sum + l.amountCents, 0) ?? 0;
          result.executed.push({
            ...base,
            journalEntryId: firstEntry?.entry.id ?? null,
            amountCents: executed.schedule?.installmentCents ?? fallbackAmount,
            completed: executed.schedule?.completes ?? false,
          });
        } catch (err) {
          result.skipped.push(skipFromError(base, err));
        }
      }
    }
  }

  return result;
}
