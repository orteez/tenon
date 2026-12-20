import type { ModuleManifest } from "@tenon/manifest-sdk";
import { capitalContributionsManifest } from "@tenon/module-capital-contributions";
import { deferredRevenueManifest } from "@tenon/module-deferred-revenue";
import { expenseReportsManifest } from "@tenon/module-expense-reports";
import { fixedAssetsManifest } from "@tenon/module-fixed-assets";
import { inventoryAdjustmentsManifest } from "@tenon/module-inventory-adjustments";
import { notesPayableManifest } from "@tenon/module-notes-payable";
import { payrollRunsManifest } from "@tenon/module-payroll-runs";
import { prepaidExpensesManifest } from "@tenon/module-prepaid-expenses";
import { purchaseOrdersManifest } from "@tenon/module-purchase-orders";
import { salesInvoicesManifest } from "@tenon/module-sales-invoices";
import { vendorCreditsManifest } from "@tenon/module-vendor-credits";

/**
 * The built-in Tenon module manifests used by CLI commands that operate on the
 * whole ERP when no manifest paths are given (e.g. `tenon coa`).
 *
 * To register a new module, import its manifest above and append it here.
 */
export const DEFAULT_MODULE_MANIFESTS: readonly ModuleManifest[] = [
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
