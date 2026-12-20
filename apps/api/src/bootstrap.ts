import {
  type Actor,
  type KernelDatabase,
  createKernelApp,
  createRecord,
  executeTransition,
  seedChartOfAccounts,
} from "@tenon/kernel";
import type { ModuleManifest, RecordData, RecordLines } from "@tenon/manifest-sdk";
import {
  CAPITAL_CONTRIBUTION_SEEDS,
  capitalContributionsManifest,
} from "@tenon/module-capital-contributions";
import { DEFERRED_REVENUE_SEEDS, deferredRevenueManifest } from "@tenon/module-deferred-revenue";
import { EXPENSE_REPORT_SEEDS, expenseReportsManifest } from "@tenon/module-expense-reports";
import { FIXED_ASSET_SEEDS, fixedAssetsManifest } from "@tenon/module-fixed-assets";
import {
  INVENTORY_ADJUSTMENT_SEEDS,
  inventoryAdjustmentsManifest,
} from "@tenon/module-inventory-adjustments";
import { NOTES_PAYABLE_SEEDS, notesPayableManifest } from "@tenon/module-notes-payable";
import { PAYROLL_RUN_SEEDS, payrollRunsManifest } from "@tenon/module-payroll-runs";
import { PREPAID_EXPENSE_SEEDS, prepaidExpensesManifest } from "@tenon/module-prepaid-expenses";
import { PURCHASE_ORDER_SEEDS, purchaseOrdersManifest } from "@tenon/module-purchase-orders";
import { SALES_INVOICE_SEEDS, salesInvoicesManifest } from "@tenon/module-sales-invoices";
import { VENDOR_CREDIT_SEEDS, vendorCreditsManifest } from "@tenon/module-vendor-credits";
import { type SimEnvironment, createSimEnvironment } from "@tenon/sim-harness";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { generateOpenApiSpec } from "./openapi.js";

export type RuntimeMode = "pglite" | "postgres";

export interface SeedTransitionStep {
  transitionId: string;
  actorId: string;
  actorRoles: string[];
  actorName?: string;
  reason?: string;
  postingDate?: Date;
}

export interface SeedRecordLike {
  id: string;
  data: RecordData;
  lines?: RecordLines;
  targetTransitions?: readonly SeedTransitionStep[];
}

export interface ModuleSeedBundle {
  manifest: ModuleManifest;
  records: readonly SeedRecordLike[];
  creator: Actor;
}

export interface ModuleRegistration {
  manifest: ModuleManifest;
  seeds?: readonly SeedRecordLike[];
  seedCreator?: Actor;
}

export interface RuntimeModuleSummary {
  id: string;
  name: string;
  version: string;
  entityName: string;
  states: string[];
  transitions: string[];
}

export interface RuntimeStatusResponse {
  ok: true;
  service: "@tenon/api";
  mode: RuntimeMode;
  startedAt: string;
  uptimeMs: number;
  uptimeSeconds: number;
  moduleCount: number;
  moduleIds: string[];
  modules: RuntimeModuleSummary[];
}

export interface TenonApiRuntimeBaseOptions {
  manifests: readonly ModuleManifest[];
  seedRecords?: readonly ModuleSeedBundle[];
  defaultActor?: Actor;
  corsOrigin?: string | string[];
}

export interface TenonApiPgliteOptions extends TenonApiRuntimeBaseOptions {
  db?: undefined;
  onClose?: undefined;
}

export interface TenonApiPostgresOptions extends TenonApiRuntimeBaseOptions {
  db: KernelDatabase;
  onClose?: () => Promise<void>;
}

export type TenonApiRuntimeOptions = TenonApiPgliteOptions | TenonApiPostgresOptions;

export interface TenonApiRuntimeBase {
  app: Hono;
  db: KernelDatabase;
  mode: RuntimeMode;
  manifests: readonly ModuleManifest[];
  startedAt: string;
  close: () => Promise<void>;
}

export interface PgliteTenonApiRuntime extends TenonApiRuntimeBase {
  mode: "pglite";
  env: SimEnvironment;
}

export interface PostgresTenonApiRuntime extends TenonApiRuntimeBase {
  mode: "postgres";
  env: undefined;
}

export type TenonApiRuntime = PgliteTenonApiRuntime | PostgresTenonApiRuntime;

export interface TenonApiServerOptions {
  manifests?: readonly ModuleManifest[];
  seeds?: readonly ModuleSeedBundle[];
  modules?: readonly ModuleRegistration[];
  defaultActor?: Actor;
  db?: KernelDatabase;
  onClose?: () => Promise<void>;
  corsOrigin?: string | string[];
  seedOnStart?: boolean;
}

export const DEFAULT_API_ACTOR: Actor = {
  id: "actor_finance_manager",
  name: "Elena Vance",
  roles: ["finance_manager"],
};

const DEFAULT_CORS_ALLOW_METHODS = ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS", "HEAD"];

const DEFAULT_CORS_ALLOW_HEADERS = [
  "Content-Type",
  "Authorization",
  "x-tenon-actor-id",
  "x-tenon-actor-roles",
  "x-tenon-actor-name",
  "x-idempotency-key",
];

/**
 * Returns the default vertical module registry with seed datasets and creator personas.
 * Extend by passing additional module registrations via `extraModules`.
 */
export function createDefaultModuleRegistry(
  extraModules: readonly ModuleRegistration[] = [],
): ModuleRegistration[] {
  return [
    {
      manifest: purchaseOrdersManifest,
      seeds: PURCHASE_ORDER_SEEDS,
      seedCreator: {
        id: "actor_buyer",
        name: "Marcus Chen",
        roles: ["buyer"],
      },
    },
    {
      manifest: salesInvoicesManifest,
      seeds: SALES_INVOICE_SEEDS,
      seedCreator: {
        id: "actor_ar_clerk",
        name: "Hannah Park",
        roles: ["ar_clerk"],
      },
    },
    {
      manifest: inventoryAdjustmentsManifest,
      seeds: INVENTORY_ADJUSTMENT_SEEDS,
      seedCreator: {
        id: "actor_warehouse",
        name: "Devon Brooks",
        roles: ["warehouse"],
      },
    },
    {
      manifest: expenseReportsManifest,
      seeds: EXPENSE_REPORT_SEEDS,
      seedCreator: {
        id: "actor_employee",
        name: "Maya Lin",
        roles: ["employee"],
      },
    },
    {
      manifest: payrollRunsManifest,
      seeds: PAYROLL_RUN_SEEDS,
      seedCreator: {
        id: "actor_payroll_clerk",
        name: "Jordan Reyes",
        roles: ["payroll_clerk"],
      },
    },
    {
      manifest: capitalContributionsManifest,
      seeds: CAPITAL_CONTRIBUTION_SEEDS,
      seedCreator: {
        id: "actor_legal_counsel",
        name: "claire_legal",
        roles: ["legal_counsel"],
      },
    },
    {
      manifest: fixedAssetsManifest,
      seeds: FIXED_ASSET_SEEDS,
      seedCreator: {
        id: "actor_asset_custodian",
        name: "sam_custodian",
        roles: ["asset_custodian"],
      },
    },
    {
      manifest: deferredRevenueManifest,
      seeds: DEFERRED_REVENUE_SEEDS,
      seedCreator: {
        id: "actor_billing_ops",
        name: "Devon Park",
        roles: ["billing_ops"],
      },
    },
    {
      manifest: vendorCreditsManifest,
      seeds: VENDOR_CREDIT_SEEDS,
      seedCreator: {
        id: "actor_ap_clerk",
        name: "Hannah Lin",
        roles: ["ap_clerk"],
      },
    },
    {
      manifest: notesPayableManifest,
      seeds: NOTES_PAYABLE_SEEDS,
      seedCreator: {
        id: "actor_loan_officer",
        name: "Rafael Ortiz",
        roles: ["loan_officer"],
      },
    },
    {
      manifest: prepaidExpensesManifest,
      seeds: PREPAID_EXPENSE_SEEDS,
      seedCreator: {
        id: "actor_ap_clerk",
        name: "Marcus Webb",
        roles: ["ap_clerk"],
      },
    },
    ...extraModules,
  ];
}

function assertUniqueManifests(manifests: readonly ModuleManifest[]): void {
  const seen = new Set<string>();
  for (const manifest of manifests) {
    if (seen.has(manifest.id)) {
      throw new Error(`Duplicate module manifest id "${manifest.id}" in Tenon API runtime`);
    }
    seen.add(manifest.id);
  }
}

async function applySeedBundles(
  db: KernelDatabase,
  seedRecords: readonly ModuleSeedBundle[],
): Promise<void> {
  for (const bundle of seedRecords) {
    for (const seed of bundle.records) {
      await createRecord(
        db,
        bundle.manifest,
        {
          id: seed.id,
          data: seed.data,
          lines: seed.lines,
        },
        bundle.creator,
      );
      for (const step of seed.targetTransitions ?? []) {
        await executeTransition(db, bundle.manifest, {
          recordId: seed.id,
          transitionId: step.transitionId,
          actor: {
            id: step.actorId,
            name: step.actorName,
            roles: step.actorRoles,
          },
          reason: step.reason,
          postingDate: step.postingDate,
        });
      }
    }
  }
}

function summarizeModules(manifests: readonly ModuleManifest[]): RuntimeModuleSummary[] {
  return manifests.map((manifest) => ({
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    entityName: manifest.entityName,
    states: manifest.states.map((state) => state.id),
    transitions: manifest.transitions.map((transition) => transition.id),
  }));
}

function mountApiApp(params: {
  db: KernelDatabase;
  manifests: readonly ModuleManifest[];
  mode: RuntimeMode;
  defaultActor: Actor;
  startedAtMs: number;
  startedAtIso: string;
  corsOrigin?: string | string[];
}): Hono {
  const app = new Hono();
  const moduleSummaries = summarizeModules(params.manifests);
  const moduleIds = params.manifests.map((manifest) => manifest.id);

  app.use(
    "/api/*",
    cors({
      origin: params.corsOrigin ?? "*",
      allowMethods: DEFAULT_CORS_ALLOW_METHODS,
      allowHeaders: DEFAULT_CORS_ALLOW_HEADERS,
      exposeHeaders: ["Content-Length"],
      maxAge: 600,
    }),
  );

  app.get("/api/runtime", (c) => {
    const uptimeMs = Math.max(0, Date.now() - params.startedAtMs);
    const payload: RuntimeStatusResponse = {
      ok: true,
      service: "@tenon/api",
      mode: params.mode,
      startedAt: params.startedAtIso,
      uptimeMs,
      uptimeSeconds: Number((uptimeMs / 1000).toFixed(3)),
      moduleCount: moduleSummaries.length,
      moduleIds,
      modules: moduleSummaries,
    };
    return c.json(payload);
  });

  const openApiSpec = generateOpenApiSpec(params.manifests);
  app.get("/api/openapi.json", (c) => c.json(openApiSpec));

  const kernelApp = createKernelApp({
    db: params.db,
    manifests: params.manifests,
    defaultActor: params.defaultActor,
  });

  app.route("/", kernelApp);

  return app;
}

/**
 * Boots the Tenon HTTP API runtime over either an isolated zero-config PGlite
 * database (default) or an injected production PostgreSQL `KernelDatabase`.
 */
export async function createTenonApiRuntime(
  options: TenonApiPgliteOptions,
): Promise<PgliteTenonApiRuntime>;
export async function createTenonApiRuntime(
  options: TenonApiPostgresOptions,
): Promise<PostgresTenonApiRuntime>;
export async function createTenonApiRuntime(
  options: TenonApiRuntimeOptions,
): Promise<TenonApiRuntime>;
export async function createTenonApiRuntime(
  options: TenonApiRuntimeOptions,
): Promise<TenonApiRuntime> {
  const manifests = [...options.manifests];
  assertUniqueManifests(manifests);

  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();
  const defaultActor = options.defaultActor ?? DEFAULT_API_ACTOR;

  if (options.db !== undefined) {
    const db = options.db;
    for (const manifest of manifests) {
      await seedChartOfAccounts(db, manifest.chartOfAccounts);
    }
    if (options.seedRecords && options.seedRecords.length > 0) {
      await applySeedBundles(db, options.seedRecords);
    }

    const app = mountApiApp({
      db,
      manifests,
      mode: "postgres",
      defaultActor,
      startedAtMs,
      startedAtIso: startedAt,
      corsOrigin: options.corsOrigin,
    });

    const onClose = options.onClose;
    return {
      app,
      db,
      mode: "postgres",
      env: undefined,
      manifests,
      startedAt,
      close: async () => {
        if (onClose) {
          await onClose();
        }
      },
    };
  }

  const env = await createSimEnvironment(manifests);
  try {
    if (options.seedRecords && options.seedRecords.length > 0) {
      await applySeedBundles(env.db, options.seedRecords);
    }
  } catch (error) {
    await env.close();
    throw error;
  }

  const app = mountApiApp({
    db: env.db,
    manifests,
    mode: "pglite",
    defaultActor,
    startedAtMs,
    startedAtIso: startedAt,
    corsOrigin: options.corsOrigin,
  });

  return {
    app,
    db: env.db,
    mode: "pglite",
    env,
    manifests,
    startedAt,
    close: async () => {
      await env.close();
    },
  };
}

/**
 * High-level parameterized API server factory.
 * Uses either explicit `{ manifests, seeds }` or a `ModuleRegistration[]` list
 * (defaulting to `createDefaultModuleRegistry()`).
 */
export async function createTenonApiServer(
  options: TenonApiServerOptions = {},
): Promise<TenonApiRuntime> {
  const defaultActor = options.defaultActor ?? DEFAULT_API_ACTOR;

  let manifests: readonly ModuleManifest[];
  let seedRecords: ModuleSeedBundle[] | undefined;

  if (options.manifests) {
    manifests = options.manifests;
    seedRecords = options.seeds ? [...options.seeds] : undefined;
  } else {
    const registry = options.modules ?? createDefaultModuleRegistry();
    manifests = registry.map((entry) => entry.manifest);
    if (options.seeds) {
      seedRecords = [...options.seeds];
    } else if (options.seedOnStart !== false) {
      seedRecords = registry
        .filter(
          (entry): entry is ModuleRegistration & { seeds: readonly SeedRecordLike[] } =>
            entry.seeds !== undefined && entry.seeds.length > 0,
        )
        .map((entry) => ({
          manifest: entry.manifest,
          records: entry.seeds,
          creator: entry.seedCreator ?? defaultActor,
        }));
    }
  }

  if (options.db !== undefined) {
    return createTenonApiRuntime({
      manifests,
      seedRecords,
      defaultActor,
      db: options.db,
      onClose: options.onClose,
      corsOrigin: options.corsOrigin,
    });
  }

  return createTenonApiRuntime({
    manifests,
    seedRecords,
    defaultActor,
    corsOrigin: options.corsOrigin,
  });
}
