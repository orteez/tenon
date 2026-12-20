import {
  type Actor,
  GuardViolationError,
  InvalidStateTransitionError,
  PeriodLockedError,
  RbacError,
  createRecord,
  evaluateTransitionGuards,
  executeTransition,
  getAllowedRolesForPermission,
  getRecord,
  hasAnyRole,
  listJournalEntries,
  resolveTransitionSchedule,
  setFiscalPeriodStatus,
  updateRecord,
} from "@tenon/kernel";
import {
  type LineItemRow,
  type ModuleManifest,
  type RecordData,
  type RecordLines,
  computeDerivedFields,
  getStateDefinition,
} from "@tenon/manifest-sdk";
import fc from "fast-check";
import { createSimEnvironment } from "./env.js";
import { assertKernelInvariants } from "./invariants.js";

export interface FuzzOptions {
  numRuns?: number;
  maxCommandsPerRun?: number;
  seed?: number;
  recordPayloadArbitrary?: fc.Arbitrary<{ data: RecordData; lines: RecordLines }>;
}

export interface FuzzSummary {
  runsExecuted: number;
  totalCommandsExecuted: number;
  transitionsSucceeded: number;
  rbacDenialsVerified: number;
  invalidTransitionsBlocked: number;
  guardViolationsBlocked: number;
  periodLocksEnforced: number;
}

function buildDefaultLineRowArbitrary(
  manifest: ModuleManifest,
  relationName: string,
): fc.Arbitrary<LineItemRow> {
  const rel = manifest.relations.find((r) => r.name === relationName);
  if (!rel?.lineFields) {
    return fc.constant({});
  }
  const recordSpec: Record<string, fc.Arbitrary<unknown>> = {};
  for (const lf of rel.lineFields) {
    if (lf.computed) continue;
    switch (lf.type) {
      case "string":
        recordSpec[lf.name] = fc.stringMatching(/^[A-Z0-9-]{3,10}$/);
        break;
      case "integer":
        recordSpec[lf.name] = fc.integer({ min: Math.max(1, lf.min ?? 1), max: 50 });
        break;
      case "money":
        recordSpec[lf.name] = fc.integer({ min: Math.max(100, lf.min ?? 100), max: 250_000 });
        break;
      case "boolean":
        recordSpec[lf.name] = fc.boolean();
        break;
      case "enum":
        recordSpec[lf.name] =
          lf.enumValues && lf.enumValues.length > 0
            ? fc.constantFrom(...lf.enumValues)
            : fc.constant("default");
        break;
    }
  }
  return fc.record(recordSpec);
}

function buildDefaultPayloadArbitrary(
  manifest: ModuleManifest,
): fc.Arbitrary<{ data: RecordData; lines: RecordLines }> {
  const dataSpec: Record<string, fc.Arbitrary<unknown>> = {};
  for (const field of manifest.fields) {
    if (field.computed) continue;
    switch (field.type) {
      case "string":
      case "text":
      case "reference":
        dataSpec[field.name] = fc.stringMatching(/^[A-Za-z0-9_-]{4,14}$/);
        break;
      case "integer":
        dataSpec[field.name] = fc.integer({ min: 1, max: 1000 });
        break;
      case "money":
        dataSpec[field.name] = fc.integer({ min: 100, max: 500_000 });
        break;
      case "boolean":
        dataSpec[field.name] = fc.boolean();
        break;
      case "date":
        dataSpec[field.name] = fc.constant("2026-06-15");
        break;
      case "datetime":
        dataSpec[field.name] = fc.constant("2026-06-15T12:00:00.000Z");
        break;
      case "enum":
        dataSpec[field.name] =
          field.enumValues && field.enumValues.length > 0
            ? fc.constantFrom(...field.enumValues)
            : fc.constant("default");
        break;
    }
  }

  const linesSpec: Record<string, fc.Arbitrary<LineItemRow[]>> = {};
  for (const rel of manifest.relations) {
    if (rel.kind === "line_items") {
      // Occasionally generate 0 lines to exercise non_empty_lines guards!
      linesSpec[rel.name] = fc.oneof(
        {
          weight: 5,
          arbitrary: fc.array(buildDefaultLineRowArbitrary(manifest, rel.name), {
            minLength: 1,
            maxLength: 4,
          }),
        },
        { weight: 1, arbitrary: fc.constant<LineItemRow[]>([]) },
      );
    }
  }

  return fc.record({
    data: fc.record(dataSpec),
    lines: fc.record(linesSpec),
  });
}

type FuzzAction =
  | { kind: "create"; actor: Actor; payload: { data: RecordData; lines: RecordLines } }
  | {
      kind: "transition";
      recordIdx: number;
      transitionId: string;
      actor: Actor;
      reason?: string;
    }
  | {
      kind: "update_line";
      recordIdx: number;
      actor: Actor;
      payload: { data: RecordData; lines: RecordLines };
    }
  | { kind: "toggle_period"; lock: boolean };

/**
 * Property-based state-machine, RBAC, period-lock, and double-entry ledger fuzzer.
 * Generates arbitrary sequences of operations against a live PGlite instance and
 * verifies oracle expectations + full kernel invariants after EVERY single step.
 */
export async function runModuleFuzzSuite(
  manifest: ModuleManifest,
  options: FuzzOptions = {},
): Promise<FuzzSummary> {
  const numRuns = options.numRuns ?? 35;
  const maxCommandsPerRun = options.maxCommandsPerRun ?? 18;
  const env = await createSimEnvironment([manifest]);

  const declaredRoleActors: Actor[] = manifest.roles.map((r) => ({
    id: `user_${r.id}`,
    name: r.label,
    roles: [r.id],
  }));
  const unauthorizedActors: Actor[] = [
    { id: "user_guest", name: "Unauthorized Guest", roles: ["guest"] },
    { id: "user_none", name: "No Role User", roles: [] },
  ];
  const allActors = [...declaredRoleActors, ...unauthorizedActors];
  const payloadArb = options.recordPayloadArbitrary ?? buildDefaultPayloadArbitrary(manifest);
  const transitionIds = manifest.transitions.map((t) => t.id);

  const actionArb: fc.Arbitrary<FuzzAction> = fc.oneof(
    {
      weight: 3,
      arbitrary: fc.record({
        kind: fc.constant("create" as const),
        actor: fc.constantFrom(...allActors),
        payload: payloadArb,
      }),
    },
    {
      weight: 8,
      arbitrary: fc.record({
        kind: fc.constant("transition" as const),
        recordIdx: fc.nat(4),
        transitionId: fc.constantFrom(...transitionIds),
        actor: fc.constantFrom(...allActors),
        reason: fc.oneof(
          fc.constant(undefined),
          fc.constant(""),
          fc.constant("Verified by fuzz harness"),
        ),
      }),
    },
    {
      weight: 2,
      arbitrary: fc.record({
        kind: fc.constant("update_line" as const),
        recordIdx: fc.nat(4),
        actor: fc.constantFrom(...allActors),
        payload: payloadArb,
      }),
    },
    {
      weight: 2,
      arbitrary: fc.record({
        kind: fc.constant("toggle_period" as const),
        lock: fc.boolean(),
      }),
    },
  );

  const summary: FuzzSummary = {
    runsExecuted: 0,
    totalCommandsExecuted: 0,
    transitionsSucceeded: 0,
    rbacDenialsVerified: 0,
    invalidTransitionsBlocked: 0,
    guardViolationsBlocked: 0,
    periodLocksEnforced: 0,
  };

  try {
    await fc.assert(
      fc.asyncProperty(
        fc.array(actionArb, { minLength: 4, maxLength: maxCommandsPerRun }),
        async (actions) => {
          await env.reset();
          summary.runsExecuted += 1;

          const createdIds: string[] = [];
          let periodLocked = false;
          const periodAdmin: Actor = { id: "controller", roles: ["controller"] };

          for (const action of actions) {
            summary.totalCommandsExecuted += 1;

            if (action.kind === "toggle_period") {
              await setFiscalPeriodStatus(
                env.db,
                env.defaultPeriodId,
                action.lock ? "locked" : "open",
                periodAdmin,
                action.lock ? "Month-end close" : "Reopen period",
              );
              periodLocked = action.lock;
            } else if (action.kind === "create") {
              const allowedCreateRoles = getAllowedRolesForPermission(manifest, "create");
              const canCreate = hasAnyRole(action.actor, allowedCreateRoles);
              if (!canCreate) {
                let caught: unknown;
                try {
                  await createRecord(env.db, manifest, action.payload, action.actor);
                } catch (err) {
                  caught = err;
                }
                if (!(caught instanceof RbacError)) {
                  throw new Error(
                    `Expected RbacError on unauthorized create by ${action.actor.id}, got ${String(caught)}`,
                  );
                }
                summary.rbacDenialsVerified += 1;
              } else {
                const { record } = await createRecord(
                  env.db,
                  manifest,
                  action.payload,
                  action.actor,
                );
                createdIds.push(record.id);
              }
            } else if (action.kind === "update_line") {
              if (createdIds.length === 0) continue;
              const recordId = createdIds[action.recordIdx % createdIds.length];
              if (!recordId) continue;

              const current = await getRecord(env.db, manifest, recordId);
              const stateDef = getStateDefinition(manifest, current.state);
              const allowedUpdateRoles = getAllowedRolesForPermission(manifest, "update");
              const canUpdate = hasAnyRole(action.actor, allowedUpdateRoles);

              const firstRel = manifest.relations.find((r) => r.kind === "line_items");
              if (!firstRel) continue;
              const patchLines: RecordLines = {
                [firstRel.name]: action.payload.lines[firstRel.name] ?? [],
              };

              if (!canUpdate) {
                let caught: unknown;
                try {
                  await updateRecord(
                    env.db,
                    manifest,
                    recordId,
                    { lines: patchLines },
                    action.actor,
                  );
                } catch (err) {
                  caught = err;
                }
                if (!(caught instanceof RbacError)) {
                  throw new Error(
                    `Expected RbacError on unauthorized update, got ${String(caught)}`,
                  );
                }
                summary.rbacDenialsVerified += 1;
              } else if (
                !stateDef ||
                stateDef.terminal ||
                !stateDef.editableRelations.includes(firstRel.name)
              ) {
                let caught: unknown;
                try {
                  await updateRecord(
                    env.db,
                    manifest,
                    recordId,
                    { lines: patchLines },
                    action.actor,
                  );
                } catch (err) {
                  caught = err;
                }
                if (!(caught instanceof InvalidStateTransitionError)) {
                  throw new Error(
                    `Expected InvalidStateTransitionError on non-editable update in state "${current.state}", got ${String(caught)}`,
                  );
                }
                summary.invalidTransitionsBlocked += 1;
              } else {
                await updateRecord(env.db, manifest, recordId, { lines: patchLines }, action.actor);
              }
            } else if (action.kind === "transition") {
              if (createdIds.length === 0) continue;
              const recordId = createdIds[action.recordIdx % createdIds.length];
              if (!recordId) continue;

              const transition = manifest.transitions.find((t) => t.id === action.transitionId);
              if (!transition) continue;

              const beforeRecord = await getRecord(env.db, manifest, recordId);
              const beforeEntries = await listJournalEntries(env.db, {
                moduleId: manifest.id,
                recordId,
              });

              // Oracle prediction in exact kernel enforcement order
              const isAuthorized = hasAnyRole(action.actor, transition.allowedRoles);
              const isFromValid = transition.from.includes(beforeRecord.state);
              const isReasonMissing =
                transition.requiresReason && (!action.reason || action.reason.trim().length === 0);

              let guardsPass = true;
              if (isAuthorized && isFromValid && !isReasonMissing) {
                try {
                  const computed = computeDerivedFields(
                    manifest,
                    beforeRecord.data,
                    beforeRecord.lines,
                  );
                  evaluateTransitionGuards(transition, computed.data, computed.lines);
                  // straight_line installments: completed schedules / invalid terms are 422s too
                  await resolveTransitionSchedule(env.db, manifest, transition, beforeRecord);
                } catch {
                  guardsPass = false;
                }
              }

              const expectsPeriodLock =
                isAuthorized &&
                isFromValid &&
                !isReasonMissing &&
                guardsPass &&
                periodLocked &&
                transition.ledgerHooks.length > 0;

              let caught: unknown;
              try {
                await executeTransition(env.db, manifest, {
                  recordId,
                  transitionId: transition.id,
                  actor: action.actor,
                  reason: action.reason,
                  postingDate: new Date("2026-06-15T12:00:00.000Z"),
                });
              } catch (err) {
                caught = err;
              }

              if (!isAuthorized) {
                if (!(caught instanceof RbacError)) {
                  throw new Error(
                    `Oracle expected RbacError for ${transition.id} by ${action.actor.id}, got ${String(caught)}`,
                  );
                }
                summary.rbacDenialsVerified += 1;
              } else if (!isFromValid) {
                if (!(caught instanceof InvalidStateTransitionError)) {
                  throw new Error(
                    `Oracle expected InvalidStateTransitionError for ${transition.id} from ${beforeRecord.state}, got ${String(caught)}`,
                  );
                }
                summary.invalidTransitionsBlocked += 1;
              } else if (isReasonMissing || !guardsPass) {
                if (!(caught instanceof GuardViolationError)) {
                  throw new Error(
                    `Oracle expected GuardViolationError for ${transition.id}, got ${String(caught)}`,
                  );
                }
                summary.guardViolationsBlocked += 1;
              } else if (expectsPeriodLock) {
                if (!(caught instanceof PeriodLockedError)) {
                  throw new Error(
                    `Oracle expected PeriodLockedError for ${transition.id} while period locked, got ${String(caught)}`,
                  );
                }
                summary.periodLocksEnforced += 1;
              } else {
                if (caught !== undefined) {
                  throw new Error(
                    `Oracle expected transition ${transition.id} (${beforeRecord.state} -> ${transition.to}) to succeed, but failed: ${String(caught)}`,
                  );
                }
                summary.transitionsSucceeded += 1;
              }

              // If the transition failed, verify atomicity: record & ledger MUST be untouched!
              if (caught !== undefined) {
                const afterRecord = await getRecord(env.db, manifest, recordId);
                const afterEntries = await listJournalEntries(env.db, {
                  moduleId: manifest.id,
                  recordId,
                });
                if (
                  afterRecord.state !== beforeRecord.state ||
                  afterRecord.version !== beforeRecord.version
                ) {
                  throw new Error(
                    `Atomicity violated: failed transition "${transition.id}" mutated record "${recordId}"`,
                  );
                }
                if (afterEntries.length !== beforeEntries.length) {
                  throw new Error(
                    `Atomicity violated: failed transition "${transition.id}" posted journal entries`,
                  );
                }
              }
            }

            // Verify ALL immutable kernel invariants after EVERY SINGLE STEP!
            await assertKernelInvariants(env.db, [manifest]);
          }
        },
      ),
      {
        numRuns,
        seed: options.seed ?? 20261217,
      },
    );
  } finally {
    await env.close();
  }

  return summary;
}
