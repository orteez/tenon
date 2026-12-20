import type { IncomingMessage, ServerResponse } from "node:http";
import { createKernelApp, createRecord, executeTransition } from "@tenon/kernel";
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
import { createSimEnvironment } from "@tenon/sim-harness";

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

/**
 * Boots an in-memory PGlite database + immutable @tenon/kernel Hono router
 * hosting all 11 installed vertical modules on the single shared Double-Entry GL.
 */
export async function createKernelDevMiddleware(): Promise<ConnectMiddleware> {
  const manifests: ModuleManifest[] = [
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
  const env = await createSimEnvironment(manifests);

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
