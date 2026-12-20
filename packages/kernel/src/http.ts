import type { ModuleManifest, RecordData, RecordLines } from "@tenon/manifest-sdk";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import type { KernelDatabase } from "./db.js";
import {
  createRecord,
  executeTransition,
  getRecord,
  getRecordAuditLogs,
  listRecords,
  updateRecord,
} from "./engine.js";
import { KernelError, ValidationError } from "./errors.js";
import {
  closeFiscalPeriod,
  listFiscalPeriods,
  listJournalEntries,
  reverseJournalEntry,
  setFiscalPeriodStatus,
} from "./ledger.js";
import {
  type PgBossLike,
  createInMemoryPgBoss,
  dispatchPendingOutboxEvents,
  listOutboxEvents,
} from "./outbox.js";
import type { Actor } from "./rbac.js";
import {
  MAX_COMPARATIVE_PERIODS,
  type StatementPeriodOptions,
  getAccountLedger,
  getCashFlowStatement,
  getComparativeFinancialStatements,
  getFinancialStatements,
  getTrialBalance,
} from "./reports.js";
import { runScheduledTransitions } from "./schedules.js";
import type { OutboxEventStatus } from "./schema.js";

export interface KernelAppOptions {
  db: KernelDatabase;
  manifests: readonly ModuleManifest[];
  defaultActor?: Actor;
  boss?: PgBossLike;
}

const CreateRecordBodySchema = z.object({
  id: z.string().min(1).optional(),
  data: z.record(z.string(), z.unknown()),
  lines: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))).optional(),
});

const UpdateRecordBodySchema = z.object({
  data: z.record(z.string(), z.unknown()).optional(),
  lines: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))).optional(),
  expectedVersion: z.number().int().positive().optional(),
});

const TransitionBodySchema = z.object({
  reason: z.string().optional(),
  postingDate: z.string().datetime().optional(),
  expectedVersion: z.number().int().positive().optional(),
  idempotencyKey: z.string().min(1).optional(),
});

const UpdatePeriodBodySchema = z.object({
  status: z.enum(["open", "locked", "closed"]),
  reason: z.string().optional(),
});

const ReverseEntryBodySchema = z.object({
  reason: z.string(),
  postingDate: z.string().datetime().optional(),
});

const ClosePeriodBodySchema = z.object({
  reason: z.string().optional(),
});

const DispatchOutboxBodySchema = z.object({
  batchSize: z.number().int().positive().optional(),
});

function parseOptionalJsonBody(rawBody: string): unknown {
  if (rawBody.trim().length === 0) {
    return {};
  }
  try {
    return JSON.parse(rawBody);
  } catch {
    throw new ValidationError("Malformed JSON request body");
  }
}

function parseActorFromHeaders(headers: Headers, defaultActor: Actor): Actor {
  const actorId = headers.get("x-tenon-actor-id");
  const rolesHeader = headers.get("x-tenon-actor-roles");
  const actorName = headers.get("x-tenon-actor-name") ?? undefined;
  if (!actorId && !rolesHeader) {
    return defaultActor;
  }
  const roles = rolesHeader
    ? rolesHeader
        .split(",")
        .map((r) => r.trim())
        .filter((r) => r.length > 0)
    : [];
  return {
    id: actorId ?? defaultActor.id,
    name: actorName ?? defaultActor.name,
    roles,
  };
}

/**
 * Generic manifest-driven Hono API for the immutable kernel.
 * Zero module-specific backend handlers are needed.
 */
export function createKernelApp(options: KernelAppOptions): Hono {
  const app = new Hono();
  const manifestMap = new Map(options.manifests.map((m) => [m.id, m]));
  const boss: PgBossLike = options.boss ?? createInMemoryPgBoss().boss;
  const defaultActor: Actor = options.defaultActor ?? {
    id: "system",
    name: "System",
    roles: [],
  };

  app.onError((err, c) => {
    if (err instanceof KernelError) {
      return c.json(
        {
          error: {
            code: err.code,
            message: err.message,
            details: err.details,
          },
        },
        err.statusCode as ContentfulStatusCode,
      );
    }
    const message = err instanceof Error ? err.message : "Unexpected kernel error";
    return c.json({ error: { code: "INTERNAL_ERROR", message } }, 500);
  });

  app.get("/api/health", (c) => c.json({ ok: true, modules: [...manifestMap.keys()] }));

  app.get("/api/modules", (c) => c.json({ modules: options.manifests }));

  app.get("/api/modules/:moduleId/records", async (c) => {
    const manifest = manifestMap.get(c.req.param("moduleId"));
    if (!manifest) {
      return c.json({ error: { code: "MODULE_NOT_FOUND", message: "Unknown module" } }, 404);
    }
    const actor = parseActorFromHeaders(c.req.raw.headers, defaultActor);
    const records = await listRecords(options.db, manifest, actor);
    return c.json({ records });
  });

  app.post("/api/modules/:moduleId/records", async (c) => {
    const manifest = manifestMap.get(c.req.param("moduleId"));
    if (!manifest) {
      return c.json({ error: { code: "MODULE_NOT_FOUND", message: "Unknown module" } }, 404);
    }
    const actor = parseActorFromHeaders(c.req.raw.headers, defaultActor);
    const body = CreateRecordBodySchema.safeParse(await c.req.json());
    if (!body.success) {
      throw new ValidationError("Invalid request body", { issues: body.error.issues });
    }
    const result = await createRecord(
      options.db,
      manifest,
      {
        id: body.data.id,
        data: body.data.data as RecordData,
        lines: body.data.lines as RecordLines | undefined,
      },
      actor,
    );
    return c.json(result, 201);
  });

  app.get("/api/modules/:moduleId/records/:recordId", async (c) => {
    const manifest = manifestMap.get(c.req.param("moduleId"));
    if (!manifest) {
      return c.json({ error: { code: "MODULE_NOT_FOUND", message: "Unknown module" } }, 404);
    }
    const recordId = c.req.param("recordId");
    const [record, auditLogsList, entries] = await Promise.all([
      getRecord(options.db, manifest, recordId),
      getRecordAuditLogs(options.db, manifest.id, recordId),
      listJournalEntries(options.db, { moduleId: manifest.id, recordId }),
    ]);
    return c.json({ record, auditLogs: auditLogsList, journalEntries: entries });
  });

  app.patch("/api/modules/:moduleId/records/:recordId", async (c) => {
    const manifest = manifestMap.get(c.req.param("moduleId"));
    if (!manifest) {
      return c.json({ error: { code: "MODULE_NOT_FOUND", message: "Unknown module" } }, 404);
    }
    const actor = parseActorFromHeaders(c.req.raw.headers, defaultActor);
    const body = UpdateRecordBodySchema.safeParse(await c.req.json());
    if (!body.success) {
      throw new ValidationError("Invalid update body", { issues: body.error.issues });
    }
    const result = await updateRecord(
      options.db,
      manifest,
      c.req.param("recordId"),
      {
        data: body.data.data as Partial<RecordData> | undefined,
        lines: body.data.lines as RecordLines | undefined,
        expectedVersion: body.data.expectedVersion,
      },
      actor,
    );
    return c.json(result);
  });

  app.post("/api/modules/:moduleId/records/:recordId/transitions/:transitionId", async (c) => {
    const manifest = manifestMap.get(c.req.param("moduleId"));
    if (!manifest) {
      return c.json({ error: { code: "MODULE_NOT_FOUND", message: "Unknown module" } }, 404);
    }
    const actor = parseActorFromHeaders(c.req.raw.headers, defaultActor);
    const rawBody = await c.req.text();
    const parsedJson: unknown = rawBody.trim().length > 0 ? JSON.parse(rawBody) : {};
    const body = TransitionBodySchema.safeParse(parsedJson);
    if (!body.success) {
      throw new ValidationError("Invalid transition payload", { issues: body.error.issues });
    }

    const result = await executeTransition(options.db, manifest, {
      recordId: c.req.param("recordId"),
      transitionId: c.req.param("transitionId"),
      actor,
      reason: body.data.reason,
      postingDate: body.data.postingDate ? new Date(body.data.postingDate) : undefined,
      expectedVersion: body.data.expectedVersion,
      idempotencyKey: body.data.idempotencyKey,
    });
    return c.json(result);
  });

  /** Reads `?periodId=` or `?from=&to=` into statement window options (validated in reports). */
  const statementPeriodFromQuery = (
    query: (key: string) => string | undefined,
  ): StatementPeriodOptions => {
    const periodId = query("periodId")?.trim();
    const from = query("from")?.trim();
    const to = query("to")?.trim();
    return {
      ...(periodId ? { periodId } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
    };
  };

  app.get("/api/ledger/trial-balance", async (c) => {
    const trialBalance = await getTrialBalance(
      options.db,
      statementPeriodFromQuery((key) => c.req.query(key)),
    );
    return c.json(trialBalance);
  });

  app.get("/api/ledger/accounts/:accountCode/entries", async (c) => {
    const ledger = await getAccountLedger(options.db, c.req.param("accountCode"));
    return c.json(ledger);
  });

  app.get("/api/ledger/statements", async (c) => {
    const statements = await getFinancialStatements(
      options.db,
      statementPeriodFromQuery((key) => c.req.query(key)),
    );
    return c.json(statements);
  });

  app.get("/api/ledger/statements/compare", async (c) => {
    const periodIds = (c.req.queries("periodIds") ?? [])
      .flatMap((value) => value.split(","))
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
    if (periodIds.length === 0) {
      throw new ValidationError('Query parameter "periodIds" must list at least one period id');
    }
    if (periodIds.length > MAX_COMPARATIVE_PERIODS) {
      throw new ValidationError(
        `At most ${MAX_COMPARATIVE_PERIODS} periods can be compared (received ${periodIds.length})`,
        { max: MAX_COMPARATIVE_PERIODS, received: periodIds.length },
      );
    }
    const comparison = await getComparativeFinancialStatements(
      options.db,
      periodIds.map((periodId) => ({ periodId })),
    );
    return c.json(comparison);
  });

  app.get("/api/ledger/cash-flow", async (c) => {
    const rawAccount = c.req.query("account")?.trim();
    const cashAccountCode = rawAccount && rawAccount.length > 0 ? rawAccount : "1000";
    const cashFlow = await getCashFlowStatement(
      options.db,
      cashAccountCode,
      statementPeriodFromQuery((key) => c.req.query(key)),
    );
    return c.json(cashFlow);
  });

  app.get("/api/ledger/entries", async (c) => {
    const entries = await listJournalEntries(options.db);
    return c.json({ entries });
  });

  app.post("/api/ledger/entries/:entryId/reverse", async (c) => {
    const actor = parseActorFromHeaders(c.req.raw.headers, defaultActor);
    const parsedJson = parseOptionalJsonBody(await c.req.text());
    const body = ReverseEntryBodySchema.safeParse(parsedJson);
    if (!body.success) {
      throw new ValidationError("Invalid reversal payload", { issues: body.error.issues });
    }
    const result = await reverseJournalEntry(options.db, {
      entryId: c.req.param("entryId"),
      actor,
      reason: body.data.reason,
      postingDate: body.data.postingDate ? new Date(body.data.postingDate) : undefined,
    });
    return c.json(result, 201);
  });

  app.get("/api/outbox", async (c) => {
    const rawStatus = c.req.query("status");
    const rawLimit = c.req.query("limit");

    let status: OutboxEventStatus | undefined;
    if (rawStatus !== undefined && rawStatus.length > 0) {
      if (rawStatus !== "pending" && rawStatus !== "dispatched" && rawStatus !== "failed") {
        throw new ValidationError(`Invalid outbox status filter "${rawStatus}"`);
      }
      status = rawStatus;
    }

    let limit: number | undefined;
    if (rawLimit !== undefined && rawLimit.length > 0) {
      const parsed = Number.parseInt(rawLimit, 10);
      if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        throw new ValidationError(`Invalid outbox limit "${rawLimit}"`);
      }
      limit = parsed;
    }

    const events = await listOutboxEvents(options.db, { status, limit });
    return c.json({ events });
  });

  app.post("/api/outbox/dispatch", async (c) => {
    const parsedJson = parseOptionalJsonBody(await c.req.text());
    const body = DispatchOutboxBodySchema.safeParse(parsedJson);
    if (!body.success) {
      throw new ValidationError("Invalid outbox dispatch payload", { issues: body.error.issues });
    }
    const result = await dispatchPendingOutboxEvents(
      options.db,
      boss,
      body.data.batchSize !== undefined ? { batchSize: body.data.batchSize } : undefined,
    );
    return c.json(result);
  });

  app.get("/api/periods", async (c) => {
    const periods = await listFiscalPeriods(options.db);
    return c.json({ periods });
  });

  app.patch("/api/periods/:periodId", async (c) => {
    const actor = parseActorFromHeaders(c.req.raw.headers, defaultActor);
    const body = UpdatePeriodBodySchema.safeParse(await c.req.json());
    if (!body.success) {
      throw new ValidationError("Invalid fiscal period payload", { issues: body.error.issues });
    }
    const period = await setFiscalPeriodStatus(
      options.db,
      c.req.param("periodId"),
      body.data.status,
      actor,
      body.data.reason,
    );
    return c.json({ period });
  });

  app.post("/api/periods/:periodId/close", async (c) => {
    const actor = parseActorFromHeaders(c.req.raw.headers, defaultActor);
    const parsedJson = parseOptionalJsonBody(await c.req.text());
    const body = ClosePeriodBodySchema.safeParse(parsedJson);
    if (!body.success) {
      throw new ValidationError("Invalid fiscal period close payload", {
        issues: body.error.issues,
      });
    }
    const result = await closeFiscalPeriod(options.db, {
      periodId: c.req.param("periodId"),
      actor,
      reason: body.data.reason,
    });
    return c.json(result);
  });

  // --- Scheduled transitions (straight-line installments) ---
  app.post("/api/schedules/run", async (c) => {
    const actor = parseActorFromHeaders(c.req.raw.headers, defaultActor);
    const body = z
      .object({ periodId: z.string().min(1), dryRun: z.boolean().optional() })
      .safeParse(parseOptionalJsonBody(await c.req.text()));
    if (!body.success) {
      throw new ValidationError("Invalid schedule run payload", { issues: body.error.issues });
    }
    const result = await runScheduledTransitions(options.db, options.manifests, {
      periodId: body.data.periodId,
      actor,
      dryRun: body.data.dryRun,
    });
    return c.json(result);
  });

  return app;
}
