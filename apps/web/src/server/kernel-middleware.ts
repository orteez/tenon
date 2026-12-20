import type { IncomingMessage, ServerResponse } from "node:http";
import {
  createFiscalPeriod,
  createKernelApp,
  createRecord,
  executeTransition,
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

type ConnectMiddleware = (
  req: IncomingMessage,
  res: ServerResponse,
  next: () => void,
) => Promise<void>;

interface GenericSeedRecord {
  id: string;
  data: RecordData;
  lines: RecordLines;
  targetTransitions: Array<{
    transitionId: string;
    actorId: string;
    actorRoles: string[];
    reason?: string;
  }>;
}

async function readNodeRequestBody(req: IncomingMessage): Promise<Buffer | undefined> {
  if (req.method === "GET" || req.method === "HEAD") {
    return undefined;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return chunks.length > 0 ? Buffer.concat(chunks) : undefined;
}

async function seedModuleRecords(
  db: Awaited<ReturnType<typeof createSimEnvironment>>["db"],
  manifest: ModuleManifest,
  seeds: readonly GenericSeedRecord[],
  creator: { id: string; name: string; roles: string[] },
): Promise<void> {
  for (const seed of seeds) {
    await createRecord(db, manifest, { id: seed.id, data: seed.data, lines: seed.lines }, creator);
    for (const step of seed.targetTransitions) {
      await executeTransition(db, manifest, {
        recordId: seed.id,
        transitionId: step.transitionId,
        actor: { id: step.actorId, roles: step.actorRoles },
        reason: step.reason,
      });
    }
  }
}

const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export interface DevFiscalPeriodSpec {
  id: string;
  name: string;
  startDate: Date;
  endDate: Date;
  status: "open" | "locked" | "closed";
}

/** Month index (UTC year * 12 + month) helpers. */
function monthIndex(date: Date): number {
  return date.getUTCFullYear() * 12 + date.getUTCMonth();
}

/**
 * Monthly dev-shell fiscal calendar: Jan 2026 through Mar 2027 (extended so the current month
 * plus three more always exist, keeping `now`-dated seed postings inside a period).
 * Jan–Mar 2026 are closed and Apr–Jun 2026 locked (no activity is ever dated there), so the
 * period selector, schedule runner (`period_locked` skips) and lock statuses are demonstrable;
 * every later month is open. Periods never overlap, so posting-date lookup is unambiguous.
 */
export function buildDevFiscalPeriods(now: Date = new Date()): DevFiscalPeriodSpec[] {
  const first = 2026 * 12; // Jan 2026
  const last = Math.max(2027 * 12 + 2, monthIndex(now) + 3); // >= Mar 2027
  const periods: DevFiscalPeriodSpec[] = [];
  for (let idx = first; idx <= last; idx++) {
    const year = Math.floor(idx / 12);
    const month = idx % 12;
    const status = idx < first + 3 ? "closed" : idx < first + 6 ? "locked" : "open";
    periods.push({
      id: `fy${year}_${String(month + 1).padStart(2, "0")}`,
      name: `${MONTH_NAMES[month]} ${year}`,
      startDate: new Date(Date.UTC(year, month, 1)),
      endDate: new Date(Date.UTC(year, month + 1, 1) - 1),
      status,
    });
  }
  return periods;
}

/**
 * Replaces the sim harness's single catch-all `fy_default` period (2020–2035) with monthly
 * periods. Must run before any posting: the kernel resolves a posting date's period by range
 * overlap and takes the first match, so overlapping periods would make attribution ambiguous.
 */
export async function installMonthlyFiscalPeriods(
  env: SimEnvironment,
  now: Date = new Date(),
): Promise<DevFiscalPeriodSpec[]> {
  await env.pglite.query("DELETE FROM fiscal_periods WHERE id = $1", [env.defaultPeriodId]);
  const periods = buildDevFiscalPeriods(now);
  for (const period of periods) {
    await createFiscalPeriod(env.db, period);
  }
  return periods;
}

/** All 11 installed vertical modules hosted by the dev shell. */
export function devShellManifests(): ModuleManifest[] {
  return [
    purchaseOrdersManifest,
    salesInvoicesManifest,
    inventoryAdjustmentsManifest,
    expenseReportsManifest,
    payrollRunsManifest,
    capitalContributionsManifest,
    fixedAssetsManifest,
    deferredRevenueManifest,
    vendorCreditsManifest,
    notesPayableManifest,
    prepaidExpensesManifest,
  ];
}

/**
 * Boots the exact dev-shell dataset: in-memory PGlite kernel, monthly fiscal periods, and all
 * 11 modules seeded on the single shared Double-Entry GL. Shared by the Vite middleware and
 * the workflow test so the test exercises what the browser sees.
 */
export async function createSeededDevEnvironment(
  now: Date = new Date(),
): Promise<{ env: SimEnvironment; manifests: ModuleManifest[] }> {
  const manifests = devShellManifests();
  const env = await createSimEnvironment(manifests);
  await installMonthlyFiscalPeriods(env, now);

  // Seed opening equity capitalization first so Cash and Equity start healthy
  await seedModuleRecords(env.db, capitalContributionsManifest, CAPITAL_CONTRIBUTION_SEEDS, {
    id: "actor_legal_counsel",
    name: "Claire Novak",
    roles: ["legal_counsel"],
  });
  await seedModuleRecords(env.db, fixedAssetsManifest, FIXED_ASSET_SEEDS, {
    id: "actor_asset_custodian",
    name: "Sam Patel",
    roles: ["asset_custodian"],
  });
  await seedModuleRecords(env.db, purchaseOrdersManifest, PURCHASE_ORDER_SEEDS, {
    id: "actor_buyer",
    name: "Marcus Chen",
    roles: ["buyer"],
  });
  await seedModuleRecords(env.db, salesInvoicesManifest, SALES_INVOICE_SEEDS, {
    id: "actor_ar_clerk",
    name: "Hannah Park",
    roles: ["ar_clerk"],
  });
  await seedModuleRecords(env.db, inventoryAdjustmentsManifest, INVENTORY_ADJUSTMENT_SEEDS, {
    id: "actor_warehouse",
    name: "Devon Brooks",
    roles: ["warehouse"],
  });
  await seedModuleRecords(env.db, expenseReportsManifest, EXPENSE_REPORT_SEEDS, {
    id: "actor_employee",
    name: "Maya Lin",
    roles: ["employee"],
  });
  await seedModuleRecords(env.db, payrollRunsManifest, PAYROLL_RUN_SEEDS, {
    id: "actor_payroll_clerk",
    name: "Jordan Reyes",
    roles: ["payroll_clerk"],
  });
  await seedModuleRecords(env.db, deferredRevenueManifest, DEFERRED_REVENUE_SEEDS, {
    id: "actor_billing_ops",
    name: "Devon Park",
    roles: ["billing_ops"],
  });
  await seedModuleRecords(env.db, vendorCreditsManifest, VENDOR_CREDIT_SEEDS, {
    id: "actor_ap_clerk",
    name: "Hannah Lin",
    roles: ["ap_clerk"],
  });
  await seedModuleRecords(env.db, notesPayableManifest, NOTES_PAYABLE_SEEDS, {
    id: "actor_loan_officer",
    name: "Rafael Ortiz",
    roles: ["loan_officer"],
  });
  await seedModuleRecords(env.db, prepaidExpensesManifest, PREPAID_EXPENSE_SEEDS, {
    id: "actor_ap_clerk",
    name: "Marcus Webb",
    roles: ["ap_clerk"],
  });

  return { env, manifests };
}

/**
 * Boots an in-memory PGlite database + immutable @tenon/kernel Hono router
 * hosting all 11 installed vertical modules on the single shared Double-Entry GL.
 */
export async function createKernelDevMiddleware(): Promise<ConnectMiddleware> {
  const { env, manifests } = await createSeededDevEnvironment();

  const app = createKernelApp({
    db: env.db,
    manifests,
    defaultActor: {
      id: "actor_finance_manager",
      name: "Elena Vance",
      roles: ["finance_manager"],
    },
  });

  return async (req, res) => {
    const url = `http://localhost${req.url ?? "/"}`;
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (Array.isArray(value)) {
        for (const item of value) headers.append(key, item);
      } else if (value !== undefined) {
        headers.set(key, value);
      }
    }

    const body = await readNodeRequestBody(req);
    const webRequest = new Request(url, {
      method: req.method ?? "GET",
      headers,
      body: body ? new Uint8Array(body) : undefined,
    });

    const webResponse = await app.fetch(webRequest);
    res.statusCode = webResponse.status;
    webResponse.headers.forEach((value, key) => {
      res.setHeader(key, value);
    });
    const responseBuffer = Buffer.from(await webResponse.arrayBuffer());
    res.end(responseBuffer);
  };
}
