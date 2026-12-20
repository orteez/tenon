import {
  INVENTORY_ADJUSTMENT_SEEDS,
  inventoryAdjustmentsManifest,
} from "@tenon/module-inventory-adjustments";
import { PURCHASE_ORDER_SEEDS, purchaseOrdersManifest } from "@tenon/module-purchase-orders";
import { SALES_INVOICE_SEEDS, salesInvoicesManifest } from "@tenon/module-sales-invoices";
import { assertKernelInvariants, createSimEnvironment } from "@tenon/sim-harness";
import { describe, expect, it } from "vitest";
import {
  type RuntimeStatusResponse,
  createDefaultModuleRegistry,
  createTenonApiRuntime,
  createTenonApiServer,
} from "./bootstrap.js";
import serverEntry, {
  DEFAULT_API_PORT,
  closeSharedApiRuntime,
  parseServerPort,
  startNodeHttpServer,
} from "./server.js";

interface RecordEnvelope {
  record: {
    id: string;
    moduleId: string;
    state: string;
    version: number;
    data: Record<string, unknown>;
    lines: Record<string, Array<Record<string, unknown>>>;
  };
}

interface TrialBalanceResponse {
  accounts: Array<{
    code: string;
    name: string;
    debitCents: number;
    creditCents: number;
    netBalanceCents: number;
  }>;
  totalDebitCents: number;
  totalCreditCents: number;
  isBalanced: boolean;
}

describe("@tenon/api runtime and server", () => {
  const allManifests = [
    purchaseOrdersManifest,
    salesInvoicesManifest,
    inventoryAdjustmentsManifest,
  ] as const;

  it("serves health, runtime, modules, trial balance, CORS headers, and full CRUD + transitions across manifests", async () => {
    const runtime = await createTenonApiRuntime({
      manifests: allManifests,
      seedRecords: [
        {
          manifest: purchaseOrdersManifest,
          records: PURCHASE_ORDER_SEEDS,
          creator: { id: "actor_buyer", name: "Marcus Chen", roles: ["buyer"] },
        },
        {
          manifest: salesInvoicesManifest,
          records: SALES_INVOICE_SEEDS,
          creator: { id: "actor_ar_clerk", name: "Hannah Park", roles: ["ar_clerk"] },
        },
        {
          manifest: inventoryAdjustmentsManifest,
          records: INVENTORY_ADJUSTMENT_SEEDS,
          creator: { id: "actor_warehouse", name: "Devon Brooks", roles: ["warehouse"] },
        },
      ],
    });

    try {
      expect(runtime.mode).toBe("pglite");

      // 1. /api/health
      const healthRes = await runtime.app.request("/api/health", {
        headers: { Origin: "http://localhost:5173" },
      });
      expect(healthRes.status).toBe(200);
      expect(healthRes.headers.get("access-control-allow-origin")).toBe("*");
      const healthJson = (await healthRes.json()) as { ok: boolean; modules: string[] };
      expect(healthJson.ok).toBe(true);
      expect(healthJson.modules).toEqual([
        "purchase-orders",
        "sales-invoices",
        "inventory-adjustments",
      ]);

      // 2. CORS preflight OPTIONS for browser / Tauri / Expo clients
      const preflightRes = await runtime.app.request("/api/modules/purchase-orders/records", {
        method: "OPTIONS",
        headers: {
          Origin: "tauri://localhost",
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "content-type,x-tenon-actor-id,x-tenon-actor-roles",
        },
      });
      expect(preflightRes.status).toBe(204);
      expect(preflightRes.headers.get("access-control-allow-origin")).toBe("*");
      expect(preflightRes.headers.get("access-control-allow-methods")).toContain("POST");
      expect(preflightRes.headers.get("access-control-allow-methods")).toContain("PATCH");
      expect(preflightRes.headers.get("access-control-allow-headers")).toContain(
        "x-tenon-actor-roles",
      );

      // 3. /api/runtime
      const runtimeRes = await runtime.app.request("/api/runtime");
      expect(runtimeRes.status).toBe(200);
      const runtimeJson = (await runtimeRes.json()) as RuntimeStatusResponse;
      expect(runtimeJson.ok).toBe(true);
      expect(runtimeJson.service).toBe("@tenon/api");
      expect(runtimeJson.mode).toBe("pglite");
      expect(runtimeJson.moduleCount).toBe(3);
      expect(runtimeJson.moduleIds).toEqual([
        "purchase-orders",
        "sales-invoices",
        "inventory-adjustments",
      ]);
      expect(runtimeJson.uptimeMs).toBeGreaterThanOrEqual(0);
      expect(runtimeJson.uptimeSeconds).toBeGreaterThanOrEqual(0);
      expect(runtimeJson.modules).toHaveLength(3);

      // 4. /api/modules
      const modulesRes = await runtime.app.request("/api/modules");
      expect(modulesRes.status).toBe(200);
      const modulesJson = (await modulesRes.json()) as { modules: Array<{ id: string }> };
      expect(modulesJson.modules.map((m) => m.id)).toEqual([
        "purchase-orders",
        "sales-invoices",
        "inventory-adjustments",
      ]);

      // 5. Initial seeded /api/ledger/trial-balance
      const initialTbRes = await runtime.app.request("/api/ledger/trial-balance");
      expect(initialTbRes.status).toBe(200);
      const initialTb = (await initialTbRes.json()) as TrialBalanceResponse;
      expect(initialTb.isBalanced).toBe(true);
      expect(initialTb.totalDebitCents).toBe(initialTb.totalCreditCents);
      expect(initialTb.totalDebitCents).toBeGreaterThan(0);

      // 6. Full CRUD + Transition on Purchase Orders
      const poHeaders = {
        "content-type": "application/json",
        "x-tenon-actor-id": "actor_buyer",
        "x-tenon-actor-roles": "buyer",
      };
      const createPoRes = await runtime.app.request("/api/modules/purchase-orders/records", {
        method: "POST",
        headers: poHeaders,
        body: JSON.stringify({
          id: "po_api_e2e_01",
          data: {
            poNumber: "PO-2026-9001",
            vendorName: "Summit Precision Foundry",
            vendorCode: "VEND-901",
            costCenter: "MANUFACTURING",
            currency: "USD",
            expectedDeliveryDate: "2026-12-30",
            paymentTerms: "NET_30",
            notes: "Initial draft",
          },
          lines: {
            items: [
              {
                id: "li_e2e_1",
                sku: "BRK-STL-01",
                description: "Laser Cut Steel Bracket",
                quantity: 10,
                unitPriceCents: 2500,
              },
            ],
          },
        }),
      });
      expect(createPoRes.status).toBe(201);
      const createdPo = (await createPoRes.json()) as RecordEnvelope;
      expect(createdPo.record.id).toBe("po_api_e2e_01");
      expect(createdPo.record.state).toBe("draft");
      expect(createdPo.record.data.totalAmountCents).toBe(25_000);

      // PATCH draft PO to update quantity and recompute total
      const patchPoRes = await runtime.app.request(
        "/api/modules/purchase-orders/records/po_api_e2e_01",
        {
          method: "PATCH",
          headers: poHeaders,
          body: JSON.stringify({
            data: { notes: "Updated quantity to 20" },
            lines: {
              items: [
                {
                  id: "li_e2e_1",
                  sku: "BRK-STL-01",
                  description: "Laser Cut Steel Bracket",
                  quantity: 20,
                  unitPriceCents: 2500,
                },
              ],
            },
            expectedVersion: 1,
          }),
        },
      );
      expect(patchPoRes.status).toBe(200);
      const patchedPo = (await patchPoRes.json()) as RecordEnvelope;
      expect(patchedPo.record.version).toBe(2);
      expect(patchedPo.record.data.totalAmountCents).toBe(50_000);

      // Submit -> Approve -> Receive PO (posts GL entry)
      const submitPoRes = await runtime.app.request(
        "/api/modules/purchase-orders/records/po_api_e2e_01/transitions/submit",
        { method: "POST", headers: poHeaders, body: JSON.stringify({}) },
      );
      expect(submitPoRes.status).toBe(200);

      const approvePoRes = await runtime.app.request(
        "/api/modules/purchase-orders/records/po_api_e2e_01/transitions/approve",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tenon-actor-id": "actor_approver",
            "x-tenon-actor-roles": "approver",
          },
          body: JSON.stringify({}),
        },
      );
      expect(approvePoRes.status).toBe(200);

      const receivePoRes = await runtime.app.request(
        "/api/modules/purchase-orders/records/po_api_e2e_01/transitions/receive",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tenon-actor-id": "actor_warehouse",
            "x-tenon-actor-roles": "warehouse",
          },
          body: JSON.stringify({}),
        },
      );
      expect(receivePoRes.status).toBe(200);
      const receivedPo = (await receivePoRes.json()) as RecordEnvelope;
      expect(receivedPo.record.state).toBe("received");

      // 7. Full CRUD + Transition on Sales Invoices
      const arHeaders = {
        "content-type": "application/json",
        "x-tenon-actor-id": "actor_ar_clerk",
        "x-tenon-actor-roles": "ar_clerk",
      };
      const createSiRes = await runtime.app.request("/api/modules/sales-invoices/records", {
        method: "POST",
        headers: arHeaders,
        body: JSON.stringify({
          id: "si_api_e2e_01",
          data: {
            invoiceNumber: "INV-2026-9001",
            customerName: "Cascade BioLabs",
            customerCode: "CUST-901",
            department: "ENTERPRISE",
            currency: "USD",
            dueDate: "2027-01-15",
            paymentTerms: "NET_30",
          },
          lines: {
            items: [
              {
                id: "sli_e2e_1",
                sku: "ENT-SEAT-YR",
                description: "Enterprise Annual Seat Pack",
                quantity: 2,
                unitPriceCents: 40_000,
              },
            ],
          },
        }),
      });
      expect(createSiRes.status).toBe(201);

      const issueSiRes = await runtime.app.request(
        "/api/modules/sales-invoices/records/si_api_e2e_01/transitions/issue",
        { method: "POST", headers: arHeaders, body: JSON.stringify({}) },
      );
      expect(issueSiRes.status).toBe(200);

      const paySiRes = await runtime.app.request(
        "/api/modules/sales-invoices/records/si_api_e2e_01/transitions/record_payment",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tenon-actor-id": "actor_treasurer",
            "x-tenon-actor-roles": "treasurer",
          },
          body: JSON.stringify({}),
        },
      );
      expect(paySiRes.status).toBe(200);
      const paidSi = (await paySiRes.json()) as RecordEnvelope;
      expect(paidSi.record.state).toBe("paid");

      // 8. Full CRUD + Transition on Inventory Adjustments
      const whHeaders = {
        "content-type": "application/json",
        "x-tenon-actor-id": "actor_warehouse",
        "x-tenon-actor-roles": "warehouse",
      };
      const createAdjRes = await runtime.app.request("/api/modules/inventory-adjustments/records", {
        method: "POST",
        headers: whHeaders,
        body: JSON.stringify({
          id: "adj_api_e2e_01",
          data: {
            adjustmentNumber: "ADJ-2026-9001",
            warehouseCode: "WH_WEST",
            reasonCategory: "DAMAGED_GOODS",
            adjustmentDate: "2026-12-18",
            currency: "USD",
          },
          lines: {
            items: [
              {
                id: "adj_li_e2e_1",
                sku: "BRK-STL-01",
                description: "Damaged Steel Bracket",
                quantityRemoved: 4,
                unitCostCents: 2500,
              },
            ],
          },
        }),
      });
      expect(createAdjRes.status).toBe(201);

      const submitAdjRes = await runtime.app.request(
        "/api/modules/inventory-adjustments/records/adj_api_e2e_01/transitions/submit_review",
        { method: "POST", headers: whHeaders, body: JSON.stringify({}) },
      );
      expect(submitAdjRes.status).toBe(200);

      const postAdjRes = await runtime.app.request(
        "/api/modules/inventory-adjustments/records/adj_api_e2e_01/transitions/post_writeoff",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tenon-actor-id": "actor_inv_auditor",
            "x-tenon-actor-roles": "inventory_auditor",
          },
          body: JSON.stringify({}),
        },
      );
      expect(postAdjRes.status).toBe(200);
      const postedAdj = (await postAdjRes.json()) as RecordEnvelope;
      expect(postedAdj.record.state).toBe("posted");

      // 9. Unauthorized actor denied with 403 + CORS header preserved
      const deniedRes = await runtime.app.request("/api/modules/sales-invoices/records", {
        headers: {
          Origin: "http://localhost:8081",
          "x-tenon-actor-id": "actor_guest",
          "x-tenon-actor-roles": "guest",
        },
      });
      expect(deniedRes.status).toBe(403);
      expect(deniedRes.headers.get("access-control-allow-origin")).toBe("*");

      // 10. Trial balance grew by PO receive (50_000) + SI issue (80_000) + SI payment (80_000) + Adj writeoff (10_000)
      const finalTbRes = await runtime.app.request("/api/ledger/trial-balance");
      expect(finalTbRes.status).toBe(200);
      const finalTb = (await finalTbRes.json()) as TrialBalanceResponse;
      expect(finalTb.isBalanced).toBe(true);
      expect(finalTb.totalDebitCents).toBe(finalTb.totalCreditCents);
      expect(finalTb.totalDebitCents - initialTb.totalDebitCents).toBe(220_000);

      await assertKernelInvariants(runtime.env.db, allManifests);
    } finally {
      await runtime.close();
    }
  });

  it("supports an injected external KernelDatabase in postgres mode", async () => {
    const externalEnv = await createSimEnvironment([purchaseOrdersManifest]);
    let closeHookCalled = false;

    const runtime = await createTenonApiRuntime({
      manifests: [purchaseOrdersManifest],
      db: externalEnv.db,
      onClose: async () => {
        closeHookCalled = true;
        await externalEnv.close();
      },
    });

    try {
      expect(runtime.mode).toBe("postgres");
      expect(runtime.env).toBeUndefined();

      const runtimeRes = await runtime.app.request("/api/runtime");
      expect(runtimeRes.status).toBe(200);
      const status = (await runtimeRes.json()) as RuntimeStatusResponse;
      expect(status.mode).toBe("postgres");
      expect(status.moduleIds).toEqual(["purchase-orders"]);
    } finally {
      await runtime.close();
    }

    expect(closeHookCalled).toBe(true);
  });

  it("boots default registry via createTenonApiServer and serves via Web Fetch + Node HTTP", async () => {
    expect(parseServerPort(undefined)).toBe(DEFAULT_API_PORT);
    expect(parseServerPort("4040")).toBe(4040);
    expect(() => parseServerPort("not-a-port")).toThrow();

    const registry = createDefaultModuleRegistry();
    expect(registry.map((entry) => entry.manifest.id)).toEqual([
      "purchase-orders",
      "sales-invoices",
      "inventory-adjustments",
      "expense-reports",
      "payroll-runs",
      "capital-contributions",
      "fixed-assets",
      "deferred-revenue",
      "vendor-credits",
      "notes-payable",
      "prepaid-expenses",
    ]);

    const serverRuntime = await createTenonApiServer();
    try {
      const res = await serverRuntime.app.request("/api/runtime");
      expect(res.status).toBe(200);
      const payload = (await res.json()) as RuntimeStatusResponse;
      expect(payload.moduleCount).toBe(11);

      const openapiRes = await serverRuntime.app.request("/api/openapi.json");
      expect(openapiRes.status).toBe(200);
      const spec = (await openapiRes.json()) as {
        openapi: string;
        paths: Record<string, unknown>;
      };
      expect(spec.openapi).toBe("3.1.0");
      expect(spec.paths["/api/ledger/cash-flow"]).toBeDefined();
      expect(spec.paths["/api/modules/deferred-revenue/records"]).toBeDefined();
      expect(spec.paths["/api/modules/vendor-credits/records"]).toBeDefined();
      expect(spec.paths["/api/modules/notes-payable/records"]).toBeDefined();
      expect(spec.paths["/api/modules/prepaid-expenses/records"]).toBeDefined();
      expect(spec.paths["/api/ledger/accounts/{accountCode}/entries"]).toBeDefined();
    } finally {
      await serverRuntime.close();
    }

    // Verify default Web Fetch server entry
    expect(serverEntry.port).toBe(DEFAULT_API_PORT);
    try {
      const fetchRes = await serverEntry.fetch(new Request("http://localhost:3001/api/health"));
      expect(fetchRes.status).toBe(200);
      const body = (await fetchRes.json()) as { ok: boolean; modules: string[] };
      expect(body.ok).toBe(true);
      expect(body.modules).toHaveLength(11);
    } finally {
      await closeSharedApiRuntime();
    }

    // Verify Node HTTP adapter on ephemeral port
    const nodeServer = await startNodeHttpServer({
      port: 0,
      hostname: "127.0.0.1",
      serverOptions: {
        manifests: [purchaseOrdersManifest],
      },
    });
    try {
      expect(nodeServer.port).toBeGreaterThan(0);
      const httpRes = await globalThis.fetch(
        `http://127.0.0.1:${String(nodeServer.port)}/api/runtime`,
      );
      expect(httpRes.status).toBe(200);
      const runtimeStatus = (await httpRes.json()) as RuntimeStatusResponse;
      expect(runtimeStatus.mode).toBe("pglite");
      expect(runtimeStatus.moduleIds).toEqual(["purchase-orders"]);
    } finally {
      await nodeServer.close();
    }
  });
});
