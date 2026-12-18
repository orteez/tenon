import { PGlite } from "@electric-sql/pglite";
import {
  type KernelDatabase,
  bootstrapKernelSchema,
  createFiscalPeriod,
  kernelSchema,
  seedChartOfAccounts,
} from "@tenon/kernel";
import type { ModuleManifest } from "@tenon/manifest-sdk";
import { drizzle } from "drizzle-orm/pglite";

export interface SimEnvironment {
  pglite: PGlite;
  db: KernelDatabase;
  defaultPeriodId: string;
  reset: () => Promise<void>;
  close: () => Promise<void>;
}

const DEFAULT_PERIOD_ID = "fy_default";

async function seedDefaultPeriod(db: KernelDatabase): Promise<void> {
  await createFiscalPeriod(db, {
    id: DEFAULT_PERIOD_ID,
    name: "FY Default Open Period",
    startDate: new Date("2020-01-01T00:00:00.000Z"),
    endDate: new Date("2035-12-31T23:59:59.999Z"),
    status: "open",
  });
}

/**
 * Boots an isolated in-memory PostgreSQL (PGlite) database with the immutable
 * kernel DDL, manifest chart of accounts, and a default open fiscal period.
 */
export async function createSimEnvironment(
  manifests: readonly ModuleManifest[],
): Promise<SimEnvironment> {
  const pglite = new PGlite();
  await bootstrapKernelSchema(pglite);

  const db = drizzle(pglite, { schema: kernelSchema }) as unknown as KernelDatabase;

  for (const manifest of manifests) {
    await seedChartOfAccounts(db, manifest.chartOfAccounts);
  }
  await seedDefaultPeriod(db);

  const reset = async (): Promise<void> => {
    await pglite.exec(
      "TRUNCATE TABLE outbox_events, audit_logs, journal_lines, journal_entries, module_records, fiscal_periods CASCADE;",
    );
    await seedDefaultPeriod(db);
  };

  const close = async (): Promise<void> => {
    await pglite.close();
  };

  return {
    pglite,
    db,
    defaultPeriodId: DEFAULT_PERIOD_ID,
    reset,
    close,
  };
}
