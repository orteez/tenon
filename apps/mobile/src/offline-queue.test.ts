import {
  createKernelApp,
  createRecord,
  executeTransition,
  getTrialBalance,
  listJournalEntries,
} from "@tenon/kernel";
import { type ModuleManifest, defineModule } from "@tenon/manifest-sdk";
import { assertKernelInvariants, createSimEnvironment } from "@tenon/sim-harness";
import { describe, expect, it } from "vitest";
import {
  OfflineIntentQueue,
  OfflineNotAllowedError,
  type QueueTransport,
  getMobileSurfaceConfig,
  projectMobileCardFields,
} from "./offline-queue.js";
import {
  type ExpoSqliteLike,
  type ExpoSqliteRunResult,
  OFFLINE_QUEUE_SQL,
  type SqliteBindValue,
  createExpoSqliteStore,
  createInMemoryIntentStore,
} from "./sqlite-store.js";

const fieldReceiptsManifest: ModuleManifest = defineModule({
  id: "field-receipts",
  name: "Field Receipts",
  version: "1.0.0",
  description: "Manifest-driven warehouse dock receipt flow for offline mobile testing.",
  entityName: "FieldReceipt",
  tableName: "field_receipts",
  fields: [
    {
      name: "receiptNumber",
      label: "Receipt #",
      type: "string",
      required: true,
      surfaceHint: "monospace",
    },
    {
      name: "supplierName",
      label: "Supplier",
      type: "string",
      required: true,
    },
    {
      name: "totalAmountCents",
      label: "Total Amount",
      type: "money",
      required: true,
      readOnly: true,
      surfaceHint: "currency",
      computed: {
        kind: "line_sum",
        relation: "items",
        field: "lineTotalCents",
      },
    },
  ],
  relations: [
    {
      name: "items",
      label: "Receipt Lines",
      kind: "line_items",
      lineFields: [
        { name: "sku", label: "SKU", type: "string", required: true },
        { name: "quantity", label: "Qty", type: "integer", required: true, min: 1 },
        { name: "unitPriceCents", label: "Unit Price", type: "money", required: true, min: 1 },
        {
          name: "lineTotalCents",
          label: "Line Total",
          type: "money",
          required: true,
          readOnly: true,
          computed: {
            kind: "multiply",
            leftField: "quantity",
            rightField: "unitPriceCents",
          },
        },
      ],
    },
  ],
  roles: [
    { id: "buyer", label: "Buyer", permissions: ["read", "create", "update", "transition"] },
    { id: "approver", label: "Approver", permissions: ["read", "transition"] },
    { id: "receiver", label: "Dock Receiver", permissions: ["read", "transition"] },
    { id: "auditor", label: "Auditor", permissions: ["read"] },
    {
      id: "finance_manager",
      label: "Finance Manager",
      permissions: ["read", "create", "update", "transition"],
    },
  ],
  chartOfAccounts: [
    { code: "1300", name: "Inventory", type: "asset", normalBalance: "debit" },
    {
      code: "2110",
      name: "Goods Received Not Invoiced",
      type: "liability",
      normalBalance: "credit",
    },
  ],
  states: [
    {
      id: "draft",
      label: "Draft",
      initial: true,
      terminal: false,
      tone: "neutral",
      editableFields: ["supplierName"],
      editableRelations: ["items"],
    },
    {
      id: "approved",
      label: "Approved",
      initial: false,
      terminal: false,
      tone: "info",
      editableFields: [],
      editableRelations: [],
    },
    {
      id: "received",
      label: "Received",
      initial: false,
      terminal: false,
      tone: "success",
      editableFields: [],
      editableRelations: [],
    },
    {
      id: "cancelled",
      label: "Cancelled",
      initial: false,
      terminal: true,
      tone: "danger",
      editableFields: [],
      editableRelations: [],
    },
  ],
  transitions: [
    {
      id: "approve",
      label: "Approve",
      from: ["draft"],
      to: "approved",
      allowedRoles: ["approver", "finance_manager"],
      tone: "success",
      guards: [{ type: "non_empty_lines", relation: "items" }],
      ledgerHooks: [],
    },
    {
      id: "receive",
      label: "Confirm Dock Receipt",
      from: ["approved"],
      to: "received",
      allowedRoles: ["receiver", "finance_manager"],
      tone: "primary",
      guards: [
        { type: "non_empty_lines", relation: "items" },
        { type: "field_positive", field: "totalAmountCents" },
      ],
      ledgerHooks: [
        {
          id: "accrue_dock_grni",
          descriptionTemplate: "Dock Receipt {{receiptNumber}} ({{supplierName}})",
          entries: [
            {
              accountCode: "1300",
              side: "debit",
              amount: { kind: "field", field: "totalAmountCents" },
              memoTemplate: "Inventory received {{receiptNumber}}",
            },
            {
              accountCode: "2110",
              side: "credit",
              amount: { kind: "field", field: "totalAmountCents" },
              memoTemplate: "GRNI accrual {{receiptNumber}}",
            },
          ],
        },
      ],
    },
    {
      id: "cancel",
      label: "Cancel Receipt",
      from: ["draft", "approved"],
      to: "cancelled",
      allowedRoles: ["receiver", "finance_manager"],
      tone: "danger",
      requiresReason: true,
      guards: [],
      ledgerHooks: [],
    },
  ],
  surfaces: {
    web: {
      primitives: ["CollectionView", "RecordDetail", "StateActionBar", "AuditTimeline"],
      collection: {
        title: "Field Receipts",
        columns: ["receiptNumber", "supplierName", "totalAmountCents", "state"],
        searchableFields: ["receiptNumber", "supplierName"],
      },
      detail: {
        titleField: "receiptNumber",
        subtitleField: "supplierName",
        sections: [
          {
            id: "summary",
            title: "Summary",
            fields: ["receiptNumber", "supplierName", "totalAmountCents"],
          },
        ],
        lineItemRelation: "items",
      },
    },
    mobile: {
      offlineQueueableTransitions: ["receive", "cancel"],
      captureModes: ["barcode", "camera", "signature"],
      cardFields: ["receiptNumber", "supplierName", "totalAmountCents"],
    },
  },
});

const webOnlyManifest: ModuleManifest = defineModule({
  ...fieldReceiptsManifest,
  id: "web-only-receipts",
  surfaces: {
    web: fieldReceiptsManifest.surfaces.web,
  },
});

describe("@tenon/mobile OfflineIntentQueue", () => {
  it("blocks non-offline-queueable transitions locally with OfflineNotAllowedError and reads mobile surface metadata", async () => {
    const queue = new OfflineIntentQueue({ store: createInMemoryIntentStore() });
    await queue.init();

    await expect(
      queue.enqueueTransition(fieldReceiptsManifest, {
        recordId: "rec_1",
        transitionId: "approve",
        actorId: "actor_approver",
        actorRoles: ["approver"],
      }),
    ).rejects.toThrowError(OfflineNotAllowedError);

    await expect(
      queue.enqueueTransition(webOnlyManifest, {
        recordId: "rec_1",
        transitionId: "receive",
        actorId: "actor_receiver",
        actorRoles: ["receiver"],
      }),
    ).rejects.toThrowError(OfflineNotAllowedError);

    expect(await queue.listIntents()).toHaveLength(0);

    const mobileConfig = getMobileSurfaceConfig(fieldReceiptsManifest);
    expect(mobileConfig.offlineQueueableTransitions).toEqual(["receive", "cancel"]);
    expect(mobileConfig.captureModes).toEqual(["barcode", "camera", "signature"]);
    expect(mobileConfig.cardFields).toEqual(["receiptNumber", "supplierName", "totalAmountCents"]);

    const card = projectMobileCardFields(fieldReceiptsManifest, {
      receiptNumber: "RCV-1001",
      supplierName: "Northwind Metals",
      totalAmountCents: 45_000,
      extraInternalField: "ignored",
    });
    expect(card.map((f) => f.name)).toEqual(["receiptNumber", "supplierName", "totalAmountCents"]);
    expect(card[0]?.value).toBe("RCV-1001");
    expect(card[2]?.surfaceHint).toBe("currency");
  });

  it("enqueues offline, replays FIFO against @tenon/kernel Hono API over PGlite, posts balanced GL entries, and survives duplicate replay", async () => {
    const env = await createSimEnvironment([fieldReceiptsManifest]);
    try {
      const buyer = { id: "actor_buyer", name: "Lin", roles: ["buyer"] };
      const approver = { id: "actor_approver", name: "Dana", roles: ["approver"] };

      const recA = await createRecord(
        env.db,
        fieldReceiptsManifest,
        {
          id: "rcv_001",
          data: { receiptNumber: "RCV-001", supplierName: "Apex Steel" },
          lines: { items: [{ sku: "STL-10", quantity: 5, unitPriceCents: 10_000 }] },
        },
        buyer,
      );
      await executeTransition(env.db, fieldReceiptsManifest, {
        recordId: recA.record.id,
        transitionId: "approve",
        actor: approver,
      });

      const recB = await createRecord(
        env.db,
        fieldReceiptsManifest,
        {
          id: "rcv_002",
          data: { receiptNumber: "RCV-002", supplierName: "Cobalt Fasteners" },
          lines: { items: [{ sku: "BOLT-99", quantity: 20, unitPriceCents: 1_500 }] },
        },
        buyer,
      );
      await executeTransition(env.db, fieldReceiptsManifest, {
        recordId: recB.record.id,
        transitionId: "approve",
        actor: approver,
      });

      const app = createKernelApp({
        db: env.db,
        manifests: [fieldReceiptsManifest],
      });

      const replayedOrder: string[] = [];
      const transport: QueueTransport = async (path, init) => {
        replayedOrder.push(path);
        return app.request(path, init);
      };

      const store = createInMemoryIntentStore();
      const queue = new OfflineIntentQueue({ store });
      await queue.init();

      const intentA = await queue.enqueueTransition(fieldReceiptsManifest, {
        recordId: "rcv_001",
        transitionId: "receive",
        actorId: "actor_dock_1",
        actorName: "Sam Dock",
        actorRoles: ["receiver"],
        capturePayload: { barcode: "SKU-STL-10", signatureCaptured: true },
      });
      const intentB = await queue.enqueueTransition(fieldReceiptsManifest, {
        recordId: "rcv_002",
        transitionId: "receive",
        actorId: "actor_dock_1",
        actorRoles: ["receiver"],
      });

      expect(intentA.idempotencyKey).toMatch(/^mob_/);
      expect(intentB.idempotencyKey).toMatch(/^mob_/);
      expect(intentA.idempotencyKey).not.toBe(intentB.idempotencyKey);
      expect(intentA.status).toBe("pending");

      // Local duplicate enqueue with the same idempotencyKey is idempotent
      const duplicateEnqueue = await queue.enqueueTransition(fieldReceiptsManifest, {
        recordId: "rcv_001",
        transitionId: "receive",
        actorId: "actor_dock_1",
        actorRoles: ["receiver"],
        idempotencyKey: intentA.idempotencyKey,
      });
      expect(duplicateEnqueue.id).toBe(intentA.id);

      // Flush FIFO against live kernel Hono API
      const firstFlush = await queue.flushQueue(transport);
      expect(firstFlush.processed).toBe(2);
      expect(firstFlush.synced).toHaveLength(2);
      expect(firstFlush.rejected).toHaveLength(0);
      expect(firstFlush.deferred).toHaveLength(0);
      expect(firstFlush.pending).toHaveLength(0);
      expect(replayedOrder).toEqual([
        "/api/modules/field-receipts/records/rcv_001/transitions/receive",
        "/api/modules/field-receipts/records/rcv_002/transitions/receive",
      ]);

      // Second flush is a strict no-op (synced intents are never replayed)
      const secondFlush = await queue.flushQueue(transport);
      expect(secondFlush.processed).toBe(0);
      expect(replayedOrder).toHaveLength(2);

      // Simulate crash-before-local-ack: replay intentA's exact idempotencyKey via a fresh queue
      const replayQueue = new OfflineIntentQueue({ store: createInMemoryIntentStore() });
      await replayQueue.enqueueTransition(fieldReceiptsManifest, {
        recordId: "rcv_001",
        transitionId: "receive",
        actorId: "actor_dock_1",
        actorRoles: ["receiver"],
        idempotencyKey: intentA.idempotencyKey,
      });
      const duplicateFlush = await replayQueue.flushQueue(transport);
      expect(duplicateFlush.rejected).toHaveLength(1);
      expect(duplicateFlush.rejected[0]?.errorCode).toBe("INVALID_STATE_TRANSITION");
      expect(duplicateFlush.rejected[0]?.httpStatus).toBe(409);

      // Verify GL entries carry mob_* idempotency keys and trial balance is balanced (50_000 + 30_000 = 80_000)
      const entries = await listJournalEntries(env.db);
      expect(entries).toHaveLength(2);
      const idempotencyKeys = entries.map((e) => e.entry.idempotencyKey);
      expect(idempotencyKeys).toContain(`${intentA.idempotencyKey}:accrue_dock_grni:0`);
      expect(idempotencyKeys).toContain(`${intentB.idempotencyKey}:accrue_dock_grni:0`);

      const tb = await getTrialBalance(env.db);
      expect(tb.isBalanced).toBe(true);
      expect(tb.totalDebitCents).toBe(80_000);
      expect(tb.totalCreditCents).toBe(80_000);

      await assertKernelInvariants(env.db, [fieldReceiptsManifest]);
    } finally {
      await env.close();
    }
  });

  it("defers 423 PERIOD_LOCKED intents and syncs them once the fiscal period reopens, while halting 403 RBAC_DENIED and 422 GUARD_VIOLATION", async () => {
    const env = await createSimEnvironment([fieldReceiptsManifest]);
    try {
      const buyer = { id: "actor_buyer", roles: ["buyer"] };
      const approver = { id: "actor_approver", roles: ["approver"] };

      for (const id of ["rcv_lock", "rcv_rbac", "rcv_guard"]) {
        await createRecord(
          env.db,
          fieldReceiptsManifest,
          {
            id,
            data: { receiptNumber: id.toUpperCase(), supplierName: "Precision Supply" },
            lines: { items: [{ sku: "PART-1", quantity: 4, unitPriceCents: 2_500 }] },
          },
          buyer,
        );
        await executeTransition(env.db, fieldReceiptsManifest, {
          recordId: id,
          transitionId: "approve",
          actor: approver,
        });
      }

      const app = createKernelApp({
        db: env.db,
        manifests: [fieldReceiptsManifest],
      });
      const transport: QueueTransport = (path, init) => app.request(path, init);

      // Lock default fiscal period
      const lockRes = await app.request(`/api/periods/${env.defaultPeriodId}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          "x-tenon-actor-id": "actor_finance",
          "x-tenon-actor-roles": "finance_manager",
        },
        body: JSON.stringify({ status: "locked", reason: "Month-end close" }),
      });
      expect(lockRes.status).toBe(200);

      const queue = new OfflineIntentQueue({ store: createInMemoryIntentStore() });
      const lockedIntent = await queue.enqueueTransition(fieldReceiptsManifest, {
        recordId: "rcv_lock",
        transitionId: "receive",
        actorId: "actor_receiver",
        actorRoles: ["receiver"],
      });
      const rbacIntent = await queue.enqueueTransition(fieldReceiptsManifest, {
        recordId: "rcv_rbac",
        transitionId: "receive",
        actorId: "actor_auditor",
        actorRoles: ["auditor"],
      });
      const guardIntent = await queue.enqueueTransition(fieldReceiptsManifest, {
        recordId: "rcv_guard",
        transitionId: "cancel",
        actorId: "actor_receiver",
        actorRoles: ["receiver"],
        // Missing required reason -> 422 GUARD_VIOLATION
      });

      const firstFlush = await queue.flushQueue(transport);
      expect(firstFlush.processed).toBe(3);
      expect(firstFlush.synced).toHaveLength(0);
      expect(firstFlush.deferred).toHaveLength(1);
      expect(firstFlush.rejected).toHaveLength(2);

      expect(firstFlush.deferred[0]?.id).toBe(lockedIntent.id);
      expect(firstFlush.deferred[0]?.status).toBe("deferred");
      expect(firstFlush.deferred[0]?.retryable).toBe(true);
      expect(firstFlush.deferred[0]?.errorCode).toBe("PERIOD_LOCKED");
      expect(firstFlush.deferred[0]?.httpStatus).toBe(423);

      const rbacRow = await queue.getIntent(rbacIntent.id);
      expect(rbacRow?.status).toBe("rejected");
      expect(rbacRow?.retryable).toBe(false);
      expect(rbacRow?.errorCode).toBe("RBAC_DENIED");
      expect(rbacRow?.httpStatus).toBe(403);
      expect(rbacRow?.attempts).toBe(1);

      const guardRow = await queue.getIntent(guardIntent.id);
      expect(guardRow?.status).toBe("rejected");
      expect(guardRow?.retryable).toBe(false);
      expect(guardRow?.errorCode).toBe("GUARD_VIOLATION");
      expect(guardRow?.httpStatus).toBe(422);
      expect(guardRow?.attempts).toBe(1);

      // Zero GL entries posted while period is locked
      expect(await listJournalEntries(env.db)).toHaveLength(0);

      // Reopen fiscal period -> only the deferred intent retries and syncs; rejected intents do not loop
      const reopenRes = await app.request(`/api/periods/${env.defaultPeriodId}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          "x-tenon-actor-id": "actor_finance",
          "x-tenon-actor-roles": "finance_manager",
        },
        body: JSON.stringify({ status: "open", reason: "Reopen for dock receipts" }),
      });
      expect(reopenRes.status).toBe(200);

      const secondFlush = await queue.flushQueue(transport);
      expect(secondFlush.processed).toBe(1);
      expect(secondFlush.synced).toHaveLength(1);
      expect(secondFlush.synced[0]?.id).toBe(lockedIntent.id);
      expect(secondFlush.synced[0]?.attempts).toBe(2);
      expect(secondFlush.synced[0]?.errorCode).toBeNull();

      // Rejected intents were never retried
      expect((await queue.getIntent(rbacIntent.id))?.attempts).toBe(1);
      expect((await queue.getIntent(guardIntent.id))?.attempts).toBe(1);

      const tb = await getTrialBalance(env.db);
      expect(tb.isBalanced).toBe(true);
      expect(tb.totalDebitCents).toBe(10_000);
      expect(tb.totalCreditCents).toBe(10_000);

      await assertKernelInvariants(env.db, [fieldReceiptsManifest]);
    } finally {
      await env.close();
    }
  });

  it("keeps transient network and 5xx failures pending with incremented attempts until recovery", async () => {
    const env = await createSimEnvironment([fieldReceiptsManifest]);
    try {
      await createRecord(
        env.db,
        fieldReceiptsManifest,
        {
          id: "rcv_retry",
          data: { receiptNumber: "RCV-RETRY", supplierName: "Atlas Freight" },
          lines: { items: [{ sku: "BOX-1", quantity: 2, unitPriceCents: 12_500 }] },
        },
        { id: "actor_buyer", roles: ["buyer"] },
      );
      await executeTransition(env.db, fieldReceiptsManifest, {
        recordId: "rcv_retry",
        transitionId: "approve",
        actor: { id: "actor_approver", roles: ["approver"] },
      });

      const app = createKernelApp({ db: env.db, manifests: [fieldReceiptsManifest] });
      const queue = new OfflineIntentQueue({ store: createInMemoryIntentStore() });
      const intent = await queue.enqueueTransition(fieldReceiptsManifest, {
        recordId: "rcv_retry",
        transitionId: "receive",
        actorId: "actor_receiver",
        actorRoles: ["receiver"],
      });

      // Attempt 1: offline / network exception
      const offlineFlush = await queue.flushQueue(async () => {
        throw new Error("Socket timed out");
      });
      expect(offlineFlush.pending).toHaveLength(1);
      expect(offlineFlush.pending[0]?.status).toBe("pending");
      expect(offlineFlush.pending[0]?.attempts).toBe(1);
      expect(offlineFlush.pending[0]?.errorCode).toBe("NETWORK_ERROR");

      // Attempt 2: 503 Service Unavailable
      const outageFlush = await queue.flushQueue(async () => ({
        ok: false,
        status: 503,
        text: async () =>
          JSON.stringify({ error: { code: "UPSTREAM_UNAVAILABLE", message: "Busy" } }),
      }));
      expect(outageFlush.pending).toHaveLength(1);
      expect(outageFlush.pending[0]?.status).toBe("pending");
      expect(outageFlush.pending[0]?.attempts).toBe(2);
      expect(outageFlush.pending[0]?.httpStatus).toBe(503);
      expect(outageFlush.pending[0]?.errorCode).toBe("UPSTREAM_UNAVAILABLE");

      // Attempt 3: connectivity restored -> syncs cleanly
      const recoveredFlush = await queue.flushQueue((path, init) => app.request(path, init));
      expect(recoveredFlush.synced).toHaveLength(1);
      expect(recoveredFlush.synced[0]?.id).toBe(intent.id);
      expect(recoveredFlush.synced[0]?.attempts).toBe(3);

      const pruned = await queue.pruneSynced();
      expect(pruned).toBe(1);
      expect(await queue.listIntents()).toHaveLength(0);

      await assertKernelInvariants(env.db, [fieldReceiptsManifest]);
    } finally {
      await env.close();
    }
  });

  it("adapts cleanly to ExpoSqliteLike via createExpoSqliteStore", async () => {
    const executedSql: string[] = [];
    const table: Array<Record<string, SqliteBindValue>> = [];
    let seqCounter = 0;

    const fakeExpoDb: ExpoSqliteLike = {
      async execAsync(source: string): Promise<void> {
        executedSql.push(source);
      },
      async runAsync(
        source: string,
        params: readonly SqliteBindValue[] = [],
      ): Promise<ExpoSqliteRunResult> {
        if (source.startsWith("INSERT INTO offline_intents")) {
          seqCounter += 1;
          table.push({
            seq: seqCounter,
            id: params[0] ?? null,
            idempotency_key: params[1] ?? null,
            module_id: params[2] ?? null,
            record_id: params[3] ?? null,
            transition_id: params[4] ?? null,
            actor_id: params[5] ?? null,
            actor_name: params[6] ?? null,
            actor_roles_json: params[7] ?? "[]",
            reason: params[8] ?? null,
            posting_date: params[9] ?? null,
            expected_version: params[10] ?? null,
            capture_payload_json: params[11] ?? null,
            status: params[12] ?? "pending",
            retryable: params[13] ?? 1,
            attempts: params[14] ?? 0,
            http_status: params[15] ?? null,
            error_code: params[16] ?? null,
            error_message: params[17] ?? null,
            created_at: params[18] ?? "",
            updated_at: params[19] ?? "",
            synced_at: params[20] ?? null,
          });
          return { changes: 1, lastInsertRowId: seqCounter };
        }
        if (source.startsWith("UPDATE offline_intents")) {
          const targetId = params[8];
          const row = table.find((r) => r.id === targetId);
          if (!row) {
            return { changes: 0, lastInsertRowId: 0 };
          }
          row.status = params[0] ?? row.status ?? "pending";
          row.retryable = params[1] ?? row.retryable ?? 0;
          row.attempts = params[2] ?? row.attempts ?? 0;
          row.http_status = params[3] ?? null;
          row.error_code = params[4] ?? null;
          row.error_message = params[5] ?? null;
          row.updated_at = params[6] ?? "";
          row.synced_at = params[7] ?? null;
          return { changes: 1, lastInsertRowId: 0 };
        }
        if (source.startsWith("DELETE FROM offline_intents")) {
          const status = params[0];
          const before = table.length;
          for (let i = table.length - 1; i >= 0; i -= 1) {
            if (table[i]?.status === status) {
              table.splice(i, 1);
            }
          }
          return { changes: before - table.length, lastInsertRowId: 0 };
        }
        return { changes: 0, lastInsertRowId: 0 };
      },
      async getAllAsync<T>(source: string, params: readonly SqliteBindValue[] = []): Promise<T[]> {
        if (source.includes("WHERE status IN")) {
          const allowed = new Set(params);
          return table.filter((r) => allowed.has(r.status ?? null)) as unknown as T[];
        }
        return [...table] as unknown as T[];
      },
      async getFirstAsync<T>(
        source: string,
        params: readonly SqliteBindValue[] = [],
      ): Promise<T | null> {
        const value = params[0];
        const found = source.includes("WHERE idempotency_key = ?")
          ? table.find((r) => r.idempotency_key === value)
          : table.find((r) => r.id === value);
        return (found as unknown as T | undefined) ?? null;
      },
    };

    const store = createExpoSqliteStore(fakeExpoDb);
    const queue = new OfflineIntentQueue({ store });
    await queue.init();

    expect(executedSql[0]).toBe(OFFLINE_QUEUE_SQL);

    const inserted = await queue.enqueueTransition(fieldReceiptsManifest, {
      recordId: "rcv_sql_1",
      transitionId: "receive",
      actorId: "actor_dock",
      actorRoles: ["receiver"],
      capturePayload: { barcode: "123456" },
    });

    const loaded = await store.getByIdempotencyKey(inserted.idempotencyKey);
    expect(loaded?.id).toBe(inserted.id);
    expect(loaded?.actorRoles).toEqual(["receiver"]);
    expect(loaded?.capturePayload).toEqual({ barcode: "123456" });

    const updated = await store.update(inserted.id, {
      status: "synced",
      retryable: false,
      attempts: 1,
      httpStatus: 200,
      updatedAt: "2026-12-17T00:00:00.000Z",
      syncedAt: "2026-12-17T00:00:00.000Z",
    });
    expect(updated.status).toBe("synced");
    expect(updated.retryable).toBe(false);
    expect(await store.listByStatus(["pending"])).toHaveLength(0);
    expect(await store.listByStatus(["synced"])).toHaveLength(1);
    expect(await store.deleteSynced()).toBe(1);
    expect(await store.listAll()).toHaveLength(0);
  });
});
