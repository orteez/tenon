import {
  type DispatchOutboxResult,
  type FiscalPeriodRow,
  type KernelDatabase,
  type PgBossLike,
  type SqlExecClient,
  bootstrapKernelSchema,
  createFiscalPeriod,
  dispatchPendingOutboxEvents,
  seedChartOfAccounts,
} from "@tenon/kernel";
import type { ModuleManifest } from "@tenon/manifest-sdk";
import { z } from "zod";

export const DEFAULT_OUTBOX_POLL_MS = 5000;
export const MIN_OUTBOX_POLL_MS = 100;
export const DEFAULT_CORS_ORIGIN = "*";

export interface DefaultFiscalPeriodInput {
  id: string;
  name: string;
  startDate: Date;
  endDate: Date;
}

export const DEFAULT_FISCAL_PERIOD: DefaultFiscalPeriodInput = {
  id: "fy_default",
  name: "FY Default Open Period",
  startDate: new Date("2020-01-01T00:00:00.000Z"),
  endDate: new Date("2035-12-31T23:59:59.999Z"),
};

/**
 * Structural result shape matching `pg.QueryResult<TRow>`.
 */
export interface PgQueryResultLike<TRow = Record<string, unknown>> {
  rows: TRow[];
  rowCount?: number | null;
}

/**
 * Structural client shape matching `pg.PoolClient`.
 */
export interface PgPoolClientLike {
  query<TRow = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<PgQueryResultLike<TRow>>;
  release(err?: Error | boolean): void;
}

/**
 * Structural pool shape matching `pg.Pool` for `drizzle-orm/node-postgres`
 * and raw kernel DDL bootstrapping without requiring `pg` at bundle time.
 */
export interface PgPoolLike {
  query<TRow = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<PgQueryResultLike<TRow>>;
  connect?: () => Promise<PgPoolClientLike>;
  end(): Promise<void>;
}

/**
 * Options subset matching real `pg-boss` `SendOptions`.
 */
export interface PgBossSendOptions {
  singletonKey?: string;
  retryLimit?: number;
  retryDelay?: number;
  retryBackoff?: boolean;
  priority?: number;
  startAfter?: number | string | Date;
  expireInSeconds?: number;
}

/**
 * Structural client shape matching `pg-boss` (`PgBoss`).
 */
export interface PgBossClientLike {
  send(
    name: string,
    data: Record<string, unknown>,
    options?: PgBossSendOptions,
  ): Promise<string | null>;
  start?: () => Promise<unknown>;
  stop?: (options?: { graceful?: boolean; timeout?: number }) => Promise<void>;
}

function isValidPostgresUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return (
      (parsed.protocol === "postgres:" || parsed.protocol === "postgresql:") &&
      parsed.hostname.length > 0
    );
  } catch {
    return false;
  }
}

const DatabaseUrlEnvSchema = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z
    .string()
    .trim()
    .refine(isValidPostgresUrl, {
      message:
        "DATABASE_URL must be a valid postgres:// or postgresql:// connection URL with a hostname",
    })
    .optional(),
);

const OutboxPollMsEnvSchema = z.preprocess(
  (value) => {
    if (value === undefined) {
      return undefined;
    }
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed === "") {
        return undefined;
      }
      if (!/^-?\d+(\.\d+)?$/.test(trimmed)) {
        return Number.NaN;
      }
      return Number(trimmed);
    }
    return value;
  },
  z
    .number({
      invalid_type_error: `TENON_OUTBOX_POLL_MS must be an integer >= ${String(MIN_OUTBOX_POLL_MS)}`,
    })
    .int(`TENON_OUTBOX_POLL_MS must be an integer >= ${String(MIN_OUTBOX_POLL_MS)}`)
    .min(MIN_OUTBOX_POLL_MS, `TENON_OUTBOX_POLL_MS must be >= ${String(MIN_OUTBOX_POLL_MS)}`)
    .default(DEFAULT_OUTBOX_POLL_MS),
);

const SeedOnStartEnvSchema = z.preprocess(
  (value) => {
    if (value === undefined || typeof value === "boolean") {
      return value;
    }
    if (typeof value === "string") {
      const normalized = value.trim().toLowerCase();
      if (normalized === "") {
        return undefined;
      }
      if (normalized === "true" || normalized === "1" || normalized === "yes") {
        return true;
      }
      if (normalized === "false" || normalized === "0" || normalized === "no") {
        return false;
      }
    }
    return value;
  },
  z
    .boolean({
      invalid_type_error:
        'TENON_SEED_ON_START must be a boolean ("true", "false", "1", "0", "yes", "no")',
    })
    .default(true),
);

const CorsOriginEnvSchema = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().trim().min(1, "TENON_CORS_ORIGIN must be non-empty").default(DEFAULT_CORS_ORIGIN),
);

/**
 * Zod schema validating Tenon PostgreSQL and outbox runtime environment variables.
 */
export const DatabaseConfigSchema = z.object({
  DATABASE_URL: DatabaseUrlEnvSchema,
  TENON_OUTBOX_POLL_MS: OutboxPollMsEnvSchema,
  TENON_SEED_ON_START: SeedOnStartEnvSchema,
  TENON_CORS_ORIGIN: CorsOriginEnvSchema,
});

export interface DatabaseConfig {
  mode: "pglite" | "postgres";
  databaseUrl?: string;
  outboxPollMs: number;
  seedOnStart: boolean;
  corsOrigin: string;
}

/**
 * Parses and validates runtime database/outbox configuration from environment variables.
 */
export function parseDatabaseConfig(env: Record<string, string | undefined>): DatabaseConfig {
  const parsed = DatabaseConfigSchema.safeParse({
    DATABASE_URL: env.DATABASE_URL,
    TENON_OUTBOX_POLL_MS: env.TENON_OUTBOX_POLL_MS,
    TENON_SEED_ON_START: env.TENON_SEED_ON_START,
    TENON_CORS_ORIGIN: env.TENON_CORS_ORIGIN,
  });

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid Tenon database configuration: ${details}`);
  }

  return {
    mode: parsed.data.DATABASE_URL ? "postgres" : "pglite",
    databaseUrl: parsed.data.DATABASE_URL,
    outboxPollMs: parsed.data.TENON_OUTBOX_POLL_MS,
    seedOnStart: parsed.data.TENON_SEED_ON_START,
    corsOrigin: parsed.data.TENON_CORS_ORIGIN,
  };
}

/**
 * Wraps a `pg.Pool`-compatible client into `@tenon/kernel`'s `SqlExecClient` interface.
 */
export function createSqlExecFromPgPool(pool: PgPoolLike): SqlExecClient {
  return {
    exec: (sql: string) => pool.query(sql),
  };
}

/**
 * Adapts a real `pg-boss` client to `@tenon/kernel`'s `PgBossLike` interface.
 */
export function createPgBossAdapter(
  client: PgBossClientLike,
  defaultOptions?: Omit<PgBossSendOptions, "singletonKey">,
): PgBossLike {
  return {
    async send(
      queue: string,
      data: Record<string, unknown>,
      options?: { singletonKey?: string; retryLimit?: number },
    ): Promise<string | null> {
      const sendOptions: PgBossSendOptions = {
        ...defaultOptions,
      };
      if (options?.singletonKey !== undefined) {
        sendOptions.singletonKey = options.singletonKey;
      }
      if (options?.retryLimit !== undefined) {
        sendOptions.retryLimit = options.retryLimit;
      }

      const hasOptions = Object.keys(sendOptions).length > 0;
      const jobId = hasOptions
        ? await client.send(queue, data, sendOptions)
        : await client.send(queue, data);
      return jobId ?? null;
    },
  };
}

export interface OutboxPollerOptions {
  db: KernelDatabase;
  boss: PgBossLike;
  intervalMs: number;
  batchSize?: number;
  onDispatch?: (result: DispatchOutboxResult) => void;
  onError?: (err: unknown) => void;
}

export interface OutboxPollerHandle {
  stop: () => void;
  tick: () => Promise<DispatchOutboxResult>;
  isRunning: () => boolean;
}

const EMPTY_DISPATCH_RESULT: DispatchOutboxResult = {
  dispatched: 0,
  failed: 0,
  scanned: 0,
};

/**
 * Starts a non-overlapping transactional outbox poller backed by `dispatchPendingOutboxEvents`.
 * Guarantees at most one in-flight dispatch cycle at a time and provides clean `stop()` shutdown.
 */
export function startOutboxPoller(options: OutboxPollerOptions): OutboxPollerHandle {
  if (!Number.isFinite(options.intervalMs) || options.intervalMs <= 0) {
    throw new RangeError(
      `Invalid outbox poller intervalMs (${String(options.intervalMs)}): expected positive finite number`,
    );
  }

  let inFlight = false;
  let stopped = false;

  const tick = async (): Promise<DispatchOutboxResult> => {
    if (inFlight) {
      return { ...EMPTY_DISPATCH_RESULT };
    }

    inFlight = true;
    try {
      const result = await dispatchPendingOutboxEvents(
        options.db,
        options.boss,
        options.batchSize !== undefined ? { batchSize: options.batchSize } : undefined,
      );
      options.onDispatch?.(result);
      return result;
    } catch (err) {
      options.onError?.(err);
      return { ...EMPTY_DISPATCH_RESULT };
    } finally {
      inFlight = false;
    }
  };

  const timer = setInterval(() => {
    if (stopped) {
      return;
    }
    void tick();
  }, options.intervalMs);

  if (
    typeof timer === "object" &&
    timer !== null &&
    "unref" in timer &&
    typeof timer.unref === "function"
  ) {
    timer.unref();
  }

  const stop = (): void => {
    if (stopped) {
      return;
    }
    stopped = true;
    clearInterval(timer);
  };

  return {
    stop,
    tick,
    isRunning: () => !stopped,
  };
}

export interface BootstrapPostgresOptions {
  sqlExec: SqlExecClient;
  db: KernelDatabase;
  manifests: readonly ModuleManifest[];
  defaultPeriod?: DefaultFiscalPeriodInput;
}

export interface BootstrapPostgresResult {
  schemaBootstrapped: true;
  seededAccountCount: number;
  manifestIds: string[];
  defaultPeriod: FiscalPeriodRow;
}

/**
 * Bootstraps a PostgreSQL database idempotently with the immutable kernel DDL,
 * all module manifest Charts of Accounts, and a default open fiscal period.
 */
export async function bootstrapPostgresDatabase(
  options: BootstrapPostgresOptions,
): Promise<BootstrapPostgresResult> {
  await bootstrapKernelSchema(options.sqlExec);

  const uniqueAccountCodes = new Set<string>();
  const manifestIds: string[] = [];

  for (const manifest of options.manifests) {
    manifestIds.push(manifest.id);
    await seedChartOfAccounts(options.db, manifest.chartOfAccounts);
    for (const account of manifest.chartOfAccounts) {
      uniqueAccountCodes.add(account.code);
    }
  }

  const periodConfig = options.defaultPeriod ?? DEFAULT_FISCAL_PERIOD;
  const defaultPeriod = await createFiscalPeriod(options.db, {
    id: periodConfig.id,
    name: periodConfig.name,
    startDate: periodConfig.startDate,
    endDate: periodConfig.endDate,
    status: "open",
  });

  return {
    schemaBootstrapped: true,
    seededAccountCount: uniqueAccountCodes.size,
    manifestIds,
    defaultPeriod,
  };
}
