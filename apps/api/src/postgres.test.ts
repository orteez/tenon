import { PGlite } from "@electric-sql/pglite";
import {
  type DispatchOutboxResult,
  type KernelDatabase,
  accounts,
  createRecord,
  executeTransition,
  kernelSchema,
  listFiscalPeriods,
  listOutboxEvents,
  setFiscalPeriodStatus,
} from "@tenon/kernel";
import { PURCHASE_ORDER_SEEDS, purchaseOrdersManifest } from "@tenon/module-purchase-orders";
import { salesInvoicesManifest } from "@tenon/module-sales-invoices";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_CORS_ORIGIN,
  DEFAULT_FISCAL_PERIOD,
  DEFAULT_OUTBOX_POLL_MS,
  DatabaseConfigSchema,
  type PgBossClientLike,
  type PgBossSendOptions,
  type PgPoolLike,
  bootstrapPostgresDatabase,
  createPgBossAdapter,
  createSqlExecFromPgPool,
  parseDatabaseConfig,
  startOutboxPoller,
} from "./postgres.js";

function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
} {
  let resolveFn: ((value: T) => void) | undefined;
  let rejectFn: ((reason?: unknown) => void) | undefined;
  const promise = new Promise<T>((resolve, reject) => {
    resolveFn = resolve;
    rejectFn = reject;
  });
  return {
    promise,
    resolve: (value: T) => {
      resolveFn?.(value);
    },
    reject: (reason?: unknown) => {
      rejectFn?.(reason);
    },
  };
}

async function createRawPgliteHandle(): Promise<{
  pglite: PGlite;
  db: KernelDatabase;
}> {
  const pglite = new PGlite();
  const db = drizzle(pglite, { schema: kernelSchema }) as unknown as KernelDatabase;
  return { pglite, db };
}

describe("parseDatabaseConfig & DatabaseConfigSchema", () => {
  it("returns safe defaults in pglite mode when env vars are absent or blank", () => {
    expect(parseDatabaseConfig({})).toEqual({
      mode: "pglite",
      databaseUrl: undefined,
      outboxPollMs: DEFAULT_OUTBOX_POLL_MS,
      seedOnStart: true,
      corsOrigin: DEFAULT_CORS_ORIGIN,
    });

    expect(
      parseDatabaseConfig({
        DATABASE_URL: "   ",
        TENON_OUTBOX_POLL_MS: "",
        TENON_SEED_ON_START: " ",
        TENON_CORS_ORIGIN: "",
      }),
    ).toEqual({
      mode: "pglite",
      databaseUrl: undefined,
      outboxPollMs: 5000,
      seedOnStart: true,
      corsOrigin: "*",
    });
  });

  it("parses valid postgres:// and postgresql:// environment configurations", () => {
    const cfg = parseDatabaseConfig({
      DATABASE_URL: "postgres://tenon:tenon@localhost:5432/tenon",
      TENON_OUTBOX_POLL_MS: "250",
      TENON_SEED_ON_START: "false",
      TENON_CORS_ORIGIN: "https://erp.tenon.dev",
    });

    expect(cfg).toEqual({
      mode: "postgres",
      databaseUrl: "postgres://tenon:tenon@localhost:5432/tenon",
      outboxPollMs: 250,
      seedOnStart: false,
      corsOrigin: "https://erp.tenon.dev",
    });

    const sslCfg = parseDatabaseConfig({
      DATABASE_URL: "postgresql://app:secret@db.internal:5432/tenon?sslmode=require",
      TENON_OUTBOX_POLL_MS: "100",
      TENON_SEED_ON_START: "0",
      TENON_CORS_ORIGIN: " http://localhost:5173 ",
    });

    expect(sslCfg.mode).toBe("postgres");
    expect(sslCfg.outboxPollMs).toBe(100);
    expect(sslCfg.seedOnStart).toBe(false);
    expect(sslCfg.corsOrigin).toBe("http://localhost:5173");

    expect(parseDatabaseConfig({ TENON_SEED_ON_START: "yes" }).seedOnStart).toBe(true);
    expect(parseDatabaseConfig({ TENON_SEED_ON_START: "1" }).seedOnStart).toBe(true);
    expect(parseDatabaseConfig({ TENON_SEED_ON_START: "no" }).seedOnStart).toBe(false);
    expect(DatabaseConfigSchema.safeParse({ TENON_OUTBOX_POLL_MS: 1000 }).success).toBe(true);
  });

  it("rejects invalid DATABASE_URL, TENON_OUTBOX_POLL_MS, and TENON_SEED_ON_START values", () => {
    const invalidUrls = [
      "http://localhost:5432/tenon",
      "mysql://tenon:tenon@localhost:3306/tenon",
      "postgres://",
      "not-a-valid-url",
    ];
    for (const url of invalidUrls) {
      expect(() => parseDatabaseConfig({ DATABASE_URL: url })).toThrow(/DATABASE_URL/i);
    }

    const invalidPolls = ["99", "0", "-500", "150.5", "abc", "500ms", "Infinity"];
    for (const pollMs of invalidPolls) {
      expect(() => parseDatabaseConfig({ TENON_OUTBOX_POLL_MS: pollMs })).toThrow(
        /TENON_OUTBOX_POLL_MS/i,
      );
    }

    const invalidBools = ["maybe", "2", "enabled"];
    for (const flag of invalidBools) {
      expect(() => parseDatabaseConfig({ TENON_SEED_ON_START: flag })).toThrow(
        /TENON_SEED_ON_START/i,
      );
    }
  });
});

describe("bootstrapPostgresDatabase & createSqlExecFromPgPool", () => {
  it("bootstraps schema, seeds all manifest accounts, and creates default open fiscal period idempotently", async () => {
    const { pglite, db } = await createRawPgliteHandle();
    const manifests = [purchaseOrdersManifest, salesInvoicesManifest] as const;

    try {
      const poolLike: PgPoolLike = {
        async query<TRow = Record<string, unknown>>(sql: string) {
          await pglite.exec(sql);
          return { rows: [] as TRow[], rowCount: 0 };
        },
        async end() {
          await pglite.close();
        },
      };

      const first = await bootstrapPostgresDatabase({
        sqlExec: createSqlExecFromPgPool(poolLike),
        db,
        manifests,
      });

      expect(first.schemaBootstrapped).toBe(true);
      expect(first.manifestIds).toEqual(["purchase-orders", "sales-invoices"]);
      expect(first.defaultPeriod.id).toBe(DEFAULT_FISCAL_PERIOD.id);
      expect(first.defaultPeriod.status).toBe("open");

      const expectedCodes = new Set([
        ...purchaseOrdersManifest.chartOfAccounts.map((a) => a.code),
        ...salesInvoicesManifest.chartOfAccounts.map((a) => a.code),
      ]);
      expect(first.seededAccountCount).toBe(expectedCodes.size);

      const seededRows = await db.select().from(accounts);
      expect(seededRows).toHaveLength(expectedCodes.size);

      // Lock the default period, then re-run bootstrap to verify idempotency never resets it
      await setFiscalPeriodStatus(
        db,
        DEFAULT_FISCAL_PERIOD.id,
        "locked",
        { id: "actor_controller", name: "Controller", roles: ["controller"] },
        "Month-end close",
      );

      const second = await bootstrapPostgresDatabase({
        sqlExec: pglite,
        db,
        manifests,
      });

      expect(second.defaultPeriod.id).toBe(DEFAULT_FISCAL_PERIOD.id);
      expect(second.defaultPeriod.status).toBe("locked");

      const accountsAfterSecond = await db.select().from(accounts);
      expect(accountsAfterSecond).toHaveLength(expectedCodes.size);

      const periods = await listFiscalPeriods(db);
      expect(periods).toHaveLength(1);
    } finally {
      await pglite.close();
    }
  });

  it("supports a custom defaultPeriod configuration", async () => {
    const { pglite, db } = await createRawPgliteHandle();

    try {
      const customPeriod = {
        id: "fy_2026_q4",
        name: "FY2026 Q4",
        startDate: new Date("2026-10-01T00:00:00.000Z"),
        endDate: new Date("2026-12-31T23:59:59.999Z"),
      };

      const result = await bootstrapPostgresDatabase({
        sqlExec: pglite,
        db,
        manifests: [purchaseOrdersManifest],
        defaultPeriod: customPeriod,
      });

      expect(result.defaultPeriod.id).toBe("fy_2026_q4");
      expect(result.defaultPeriod.name).toBe("FY2026 Q4");
      expect(result.defaultPeriod.status).toBe("open");
    } finally {
      await pglite.close();
    }
  });
});

describe("createPgBossAdapter", () => {
  it("forwards queue, payload, singletonKey, retryLimit, and default send options cleanly", async () => {
    const calls: Array<{
      name: string;
      data: Record<string, unknown>;
      options?: PgBossSendOptions;
    }> = [];

    const client: PgBossClientLike = {
      async send(name, data, options) {
        calls.push({ name, data, options });
        return "job_123";
      },
    };

    const adapter = createPgBossAdapter(client, {
      retryBackoff: true,
      retryDelay: 30,
    });

    const jobId = await adapter.send(
      "tenon.purchase-orders.receive_goods",
      { recordId: "po_1", toState: "received" },
      { singletonKey: "idem_1", retryLimit: 5 },
    );

    expect(jobId).toBe("job_123");
    expect(calls).toEqual([
      {
        name: "tenon.purchase-orders.receive_goods",
        data: { recordId: "po_1", toState: "received" },
        options: {
          retryBackoff: true,
          retryDelay: 30,
          singletonKey: "idem_1",
          retryLimit: 5,
        },
      },
    ]);
  });

  it("omits options argument when none are provided and propagates client errors", async () => {
    const sendSpy = vi
      .fn<PgBossClientLike["send"]>()
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("pg-boss connection lost"));

    const adapter = createPgBossAdapter({ send: sendSpy });

    const firstId = await adapter.send("tenon.audit.ping", { ok: true });
    expect(firstId).toBeNull();
    expect(sendSpy).toHaveBeenNthCalledWith(1, "tenon.audit.ping", { ok: true });

    await expect(
      adapter.send("tenon.audit.ping", { ok: false }, { singletonKey: "k_2" }),
    ).rejects.toThrow("pg-boss connection lost");
  });
});

describe("startOutboxPoller", () => {
  it("rejects non-positive or non-finite intervalMs values", async () => {
    const { pglite, db } = await createRawPgliteHandle();
    const boss = createPgBossAdapter({ send: async () => "job_noop" });

    try {
      expect(() => startOutboxPoller({ db, boss, intervalMs: 0 })).toThrow(RangeError);
      expect(() => startOutboxPoller({ db, boss, intervalMs: -100 })).toThrow(RangeError);
      expect(() => startOutboxPoller({ db, boss, intervalMs: Number.NaN })).toThrow(RangeError);
    } finally {
      await pglite.close();
    }
  });

  it("dispatches real kernel transition outbox events via pg-boss adapter and marks them dispatched", async () => {
    const { pglite, db } = await createRawPgliteHandle();

    try {
      await bootstrapPostgresDatabase({
        sqlExec: pglite,
        db,
        manifests: [purchaseOrdersManifest],
      });

      const seed = PURCHASE_ORDER_SEEDS[0];
      expect(seed).toBeDefined();
      if (!seed) {
        return;
      }

      await createRecord(
        db,
        purchaseOrdersManifest,
        { id: "po_outbox_1", data: seed.data, lines: seed.lines },
        { id: "actor_buyer", name: "Marcus Chen", roles: ["buyer"] },
      );

      await executeTransition(db, purchaseOrdersManifest, {
        recordId: "po_outbox_1",
        transitionId: "submit",
        actor: { id: "actor_buyer", name: "Marcus Chen", roles: ["buyer"] },
      });

      await executeTransition(db, purchaseOrdersManifest, {
        recordId: "po_outbox_1",
        transitionId: "approve",
        actor: { id: "actor_finance_manager", name: "Elena Vance", roles: ["finance_manager"] },
      });

      const pendingBefore = await listOutboxEvents(db, { status: "pending" });
      expect(pendingBefore).toHaveLength(2);

      const sentJobs: Array<{
        queue: string;
        data: Record<string, unknown>;
        options?: PgBossSendOptions;
      }> = [];

      const boss = createPgBossAdapter({
        async send(name, data, options) {
          sentJobs.push({ queue: name, data, options });
          return `job_${String(sentJobs.length)}`;
        },
      });

      const dispatchedReports: DispatchOutboxResult[] = [];
      const poller = startOutboxPoller({
        db,
        boss,
        intervalMs: 60_000,
        onDispatch: (res) => {
          dispatchedReports.push(res);
        },
      });

      try {
        expect(poller.isRunning()).toBe(true);
        const firstTick = await poller.tick();
        expect(firstTick).toEqual({ scanned: 2, dispatched: 2, failed: 0 });
        expect(dispatchedReports).toEqual([{ scanned: 2, dispatched: 2, failed: 0 }]);

        expect(sentJobs).toHaveLength(2);
        expect(sentJobs[0]?.queue).toBe("tenon.transition.executed");
        expect(sentJobs[0]?.data).toMatchObject({
          moduleId: "purchase-orders",
          recordId: "po_outbox_1",
          transitionId: "submit",
        });
        expect(sentJobs[1]?.queue).toBe("tenon.transition.executed");
        expect(sentJobs[1]?.data).toMatchObject({
          moduleId: "purchase-orders",
          recordId: "po_outbox_1",
          transitionId: "approve",
        });
        expect(sentJobs[0]?.options?.singletonKey).toBeTruthy();
        expect(sentJobs[0]?.options?.retryLimit).toBe(5);

        const remainingPending = await listOutboxEvents(db, { status: "pending" });
        expect(remainingPending).toHaveLength(0);

        const dispatchedRows = await listOutboxEvents(db, { status: "dispatched" });
        expect(dispatchedRows).toHaveLength(2);
        expect(dispatchedRows.every((row) => row.attempts === 1 && row.dispatchedAt !== null)).toBe(
          true,
        );

        // Subsequent tick should be a clean no-op
        const secondTick = await poller.tick();
        expect(secondTick).toEqual({ scanned: 0, dispatched: 0, failed: 0 });
      } finally {
        poller.stop();
        expect(poller.isRunning()).toBe(false);
      }
    } finally {
      await pglite.close();
    }
  });

  it("prevents overlapping ticks via the inFlight guard while a dispatch is running", async () => {
    const { pglite, db } = await createRawPgliteHandle();

    try {
      await bootstrapPostgresDatabase({
        sqlExec: pglite,
        db,
        manifests: [purchaseOrdersManifest],
      });

      const seed = PURCHASE_ORDER_SEEDS[0];
      expect(seed).toBeDefined();
      if (!seed) {
        return;
      }

      await createRecord(
        db,
        purchaseOrdersManifest,
        { id: "po_overlap_1", data: seed.data, lines: seed.lines },
        { id: "actor_buyer", name: "Marcus Chen", roles: ["buyer"] },
      );

      await executeTransition(db, purchaseOrdersManifest, {
        recordId: "po_overlap_1",
        transitionId: "submit",
        actor: { id: "actor_buyer", name: "Marcus Chen", roles: ["buyer"] },
      });

      const gate = createDeferred<string | null>();
      const sendStarted = createDeferred<void>();
      let sendCalls = 0;

      const boss = createPgBossAdapter({
        async send() {
          sendCalls += 1;
          sendStarted.resolve();
          return gate.promise;
        },
      });

      const onDispatch = vi.fn<(res: DispatchOutboxResult) => void>();
      const poller = startOutboxPoller({
        db,
        boss,
        intervalMs: 60_000,
        onDispatch,
      });

      try {
        const firstTickPromise = poller.tick();
        await sendStarted.promise;

        // While firstTickPromise is blocked inside boss.send, a second tick must skip immediately
        const overlappingResult = await poller.tick();
        expect(overlappingResult).toEqual({ scanned: 0, dispatched: 0, failed: 0 });
        expect(sendCalls).toBe(1);
        expect(onDispatch).not.toHaveBeenCalled();

        gate.resolve("job_released");
        const firstResult = await firstTickPromise;
        expect(firstResult).toEqual({ scanned: 1, dispatched: 1, failed: 0 });
        expect(onDispatch).toHaveBeenCalledTimes(1);
        expect(sendCalls).toBe(1);

        // inFlight guard is released after completion
        const afterResult = await poller.tick();
        expect(afterResult).toEqual({ scanned: 0, dispatched: 0, failed: 0 });
        expect(onDispatch).toHaveBeenCalledTimes(2);
      } finally {
        poller.stop();
      }
    } finally {
      await pglite.close();
    }
  });

  it("polls automatically on intervalMs and halts cleanly after stop()", async () => {
    const { pglite, db } = await createRawPgliteHandle();

    try {
      await bootstrapPostgresDatabase({
        sqlExec: pglite,
        db,
        manifests: [purchaseOrdersManifest],
      });

      const seed = PURCHASE_ORDER_SEEDS[0];
      expect(seed).toBeDefined();
      if (!seed) {
        return;
      }

      await createRecord(
        db,
        purchaseOrdersManifest,
        { id: "po_interval_1", data: seed.data, lines: seed.lines },
        { id: "actor_buyer", name: "Marcus Chen", roles: ["buyer"] },
      );

      await executeTransition(db, purchaseOrdersManifest, {
        recordId: "po_interval_1",
        transitionId: "submit",
        actor: { id: "actor_buyer", name: "Marcus Chen", roles: ["buyer"] },
      });

      const firstDispatched = createDeferred<DispatchOutboxResult>();
      let tickCount = 0;

      const boss = createPgBossAdapter({
        async send() {
          return "job_auto";
        },
      });

      const poller = startOutboxPoller({
        db,
        boss,
        intervalMs: 25,
        onDispatch: (res) => {
          tickCount += 1;
          if (res.dispatched > 0) {
            firstDispatched.resolve(res);
          }
        },
      });

      const autoRes = await firstDispatched.promise;
      expect(autoRes).toEqual({ scanned: 1, dispatched: 1, failed: 0 });

      poller.stop();
      poller.stop(); // idempotent stop
      expect(poller.isRunning()).toBe(false);

      const ticksAfterStop = tickCount;
      await new Promise((resolve) => setTimeout(resolve, 90));
      expect(tickCount).toBe(ticksAfterStop);
    } finally {
      await pglite.close();
    }
  });

  it("reports unexpected database errors to onError and releases the inFlight lock", async () => {
    const { pglite, db } = await createRawPgliteHandle();
    // Intentionally do NOT bootstrap schema so querying outbox_events fails
    const errors: unknown[] = [];

    const poller = startOutboxPoller({
      db,
      boss: createPgBossAdapter({ send: async () => "job_err" }),
      intervalMs: 60_000,
      onError: (err) => {
        errors.push(err);
      },
    });

    try {
      const first = await poller.tick();
      expect(first).toEqual({ scanned: 0, dispatched: 0, failed: 0 });
      expect(errors).toHaveLength(1);

      // Verify inFlight lock was released so a second tick runs and reports again
      const second = await poller.tick();
      expect(second).toEqual({ scanned: 0, dispatched: 0, failed: 0 });
      expect(errors).toHaveLength(2);
    } finally {
      poller.stop();
      await pglite.close();
    }
  });
});
