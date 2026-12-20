import { capitalContributionsManifest } from "@tenon/module-capital-contributions";
import { purchaseOrdersManifest } from "@tenon/module-purchase-orders";
import { describe, expect, it } from "vitest";
import { buildModuleCatalogSummary } from "../../../packages/cli/src/export-schema.js";
import { type OpenApiDocument, generateOpenApiSpec } from "./openapi.js";

function collectRefs(value: unknown, found: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectRefs(item, found);
    }
    return found;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, propValue] of Object.entries(value)) {
      if (key === "$ref" && typeof propValue === "string") {
        found.push(propValue);
      } else {
        collectRefs(propValue, found);
      }
    }
  }
  return found;
}

function hasLegacyNullableFlag(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some((item) => hasLegacyNullableFlag(item));
  }
  if (value !== null && typeof value === "object") {
    for (const [key, propValue] of Object.entries(value)) {
      if (key === "nullable") {
        return true;
      }
      if (hasLegacyNullableFlag(propValue)) {
        return true;
      }
    }
  }
  return false;
}

function assertAllRefsResolve(doc: OpenApiDocument): void {
  const refs = collectRefs(doc);
  expect(refs.length).toBeGreaterThan(0);

  for (const ref of refs) {
    if (ref.startsWith("#/components/schemas/")) {
      const schemaName = ref.slice("#/components/schemas/".length);
      expect(doc.components.schemas[schemaName], `Missing schema ref ${ref}`).toBeDefined();
    } else if (ref.startsWith("#/components/parameters/")) {
      const paramName = ref.slice("#/components/parameters/".length);
      expect(doc.components.parameters[paramName], `Missing parameter ref ${ref}`).toBeDefined();
    } else {
      throw new Error(`Unexpected $ref format: ${ref}`);
    }
  }
}

describe("generateOpenApiSpec", () => {
  it("produces a valid OpenAPI 3.1.0 document with defaults and custom options", () => {
    const defaultSpec = generateOpenApiSpec([]);
    expect(defaultSpec.openapi).toBe("3.1.0");
    expect(defaultSpec.jsonSchemaDialect).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(defaultSpec.info.title).toBe("Tenon ERP API");
    expect(defaultSpec.info.version).toBe("0.5.0");
    expect(defaultSpec.servers[0]?.url).toBe("http://localhost:3001");

    const customSpec = generateOpenApiSpec([purchaseOrdersManifest], {
      title: "Custom Tenon API",
      version: "2.3.4",
      serverUrl: "https://erp.example.com",
    });
    expect(customSpec.info.title).toBe("Custom Tenon API");
    expect(customSpec.info.version).toBe("2.3.4");
    expect(customSpec.servers).toEqual([{ url: "https://erp.example.com" }]);

    // Verify clean JSON round-trip and OpenAPI 3.1 nullable compliance.
    const roundTripped = JSON.parse(JSON.stringify(customSpec)) as OpenApiDocument;
    expect(roundTripped.openapi).toBe("3.1.0");
    expect(hasLegacyNullableFlag(roundTripped)).toBe(false);
  });

  it("includes all core kernel HTTP routes and resolves every $ref", () => {
    const spec = generateOpenApiSpec([]);

    const expectedRoutes: Array<{ path: string; method: "get" | "post" | "patch" }> = [
      { path: "/api/health", method: "get" },
      { path: "/api/runtime", method: "get" },
      { path: "/api/openapi.json", method: "get" },
      { path: "/api/modules", method: "get" },
      { path: "/api/modules/{moduleId}/records", method: "get" },
      { path: "/api/modules/{moduleId}/records", method: "post" },
      { path: "/api/modules/{moduleId}/records/{recordId}", method: "get" },
      { path: "/api/modules/{moduleId}/records/{recordId}", method: "patch" },
      {
        path: "/api/modules/{moduleId}/records/{recordId}/transitions/{transitionId}",
        method: "post",
      },
      { path: "/api/ledger/trial-balance", method: "get" },
      { path: "/api/ledger/accounts/{accountCode}/entries", method: "get" },
      { path: "/api/ledger/statements", method: "get" },
      { path: "/api/ledger/statements/compare", method: "get" },
      { path: "/api/ledger/cash-flow", method: "get" },
      { path: "/api/ledger/entries", method: "get" },
      { path: "/api/ledger/entries/{entryId}/reverse", method: "post" },
      { path: "/api/outbox", method: "get" },
      { path: "/api/outbox/dispatch", method: "post" },
      { path: "/api/periods", method: "get" },
      { path: "/api/periods/{periodId}", method: "patch" },
      { path: "/api/periods/{periodId}/close", method: "post" },
      { path: "/api/schedules/run", method: "post" },
    ];

    for (const route of expectedRoutes) {
      const pathItem = spec.paths[route.path];
      expect(pathItem, `Missing path ${route.path}`).toBeDefined();
      expect(
        pathItem?.[route.method],
        `Missing ${route.method.toUpperCase()} ${route.path}`,
      ).toBeDefined();
    }

    const cashFlowOp = spec.paths["/api/ledger/cash-flow"]?.get;
    const periodParamRefs = [
      { $ref: "#/components/parameters/StatementPeriodIdQuery" },
      { $ref: "#/components/parameters/StatementFromQuery" },
      { $ref: "#/components/parameters/StatementToQuery" },
    ];
    expect(cashFlowOp?.parameters).toEqual([
      expect.objectContaining({
        name: "account",
        in: "query",
        required: false,
      }),
      ...periodParamRefs,
    ]);
    expect(spec.paths["/api/ledger/statements"]?.get?.parameters).toEqual(periodParamRefs);
    expect(spec.paths["/api/ledger/trial-balance"]?.get?.parameters).toEqual(periodParamRefs);
    expect(spec.components.parameters.StatementPeriodIdQuery).toMatchObject({
      name: "periodId",
      in: "query",
      required: false,
    });
    expect(spec.components.parameters.StatementFromQuery).toMatchObject({
      name: "from",
      in: "query",
    });
    expect(spec.components.parameters.StatementToQuery).toMatchObject({ name: "to", in: "query" });

    const compareOp = spec.paths["/api/ledger/statements/compare"]?.get;
    expect(compareOp?.operationId).toBe("getComparativeFinancialStatements");
    expect(compareOp?.parameters).toEqual([
      { $ref: "#/components/parameters/StatementPeriodIdsQuery" },
    ]);
    expect(spec.components.parameters.StatementPeriodIdsQuery).toMatchObject({
      name: "periodIds",
      in: "query",
      required: true,
    });
    expect(compareOp?.responses["200"]?.content?.["application/json"]?.schema).toEqual({
      $ref: "#/components/schemas/ComparativeFinancialStatements",
    });
    expect(compareOp?.responses["400"]).toBeDefined();
    expect(compareOp?.responses["404"]).toBeDefined();
    expect(spec.components.schemas.ComparativeFinancialStatements?.properties?.periods).toEqual({
      type: "array",
      items: { $ref: "#/components/schemas/FinancialStatements" },
    });

    const statementsSchema = spec.components.schemas.FinancialStatements;
    expect(statementsSchema?.properties?.cashFlowStatement).toEqual({
      $ref: "#/components/schemas/CashFlowStatement",
    });
    expect(statementsSchema?.required).toContain("period");
    expect(statementsSchema?.properties?.period).toEqual({
      $ref: "#/components/schemas/StatementPeriod",
    });
    expect(spec.components.schemas.StatementPeriod?.required).toEqual([
      "periodId",
      "label",
      "from",
      "to",
    ]);
    expect(spec.components.schemas.StatementPeriod?.properties?.periodId).toEqual({
      type: ["string", "null"],
    });
    expect(spec.components.schemas.CashFlowStatement?.required).toContain("beginningCashCents");
    expect(spec.components.schemas.CashFlowStatement?.properties?.beginningCashCents).toMatchObject(
      { type: "integer" },
    );

    // Trial balance and account ledger routes + component schemas
    const tbOp = spec.paths["/api/ledger/trial-balance"]?.get;
    expect(tbOp?.responses["200"]?.content?.["application/json"]?.schema).toEqual({
      $ref: "#/components/schemas/TrialBalance",
    });
    const ledgerOp = spec.paths["/api/ledger/accounts/{accountCode}/entries"]?.get;
    expect(ledgerOp?.operationId).toBe("getAccountLedger");
    expect(ledgerOp?.parameters).toEqual([{ $ref: "#/components/parameters/AccountCodePath" }]);
    expect(spec.components.parameters.AccountCodePath).toMatchObject({
      name: "accountCode",
      in: "path",
      required: true,
    });
    expect(ledgerOp?.responses["200"]?.content?.["application/json"]?.schema).toEqual({
      $ref: "#/components/schemas/AccountLedger",
    });
    expect(ledgerOp?.responses["404"]).toBeDefined();

    const schemas = spec.components.schemas;
    expect(schemas.TrialBalance?.required).toEqual(
      expect.arrayContaining([
        "lines",
        "totalDebitCents",
        "totalCreditCents",
        "isBalanced",
        "generatedAt",
      ]),
    );
    expect(schemas.TrialBalance?.properties?.lines).toMatchObject({
      type: "array",
      items: { $ref: "#/components/schemas/TrialBalanceLine" },
    });
    expect(schemas.TrialBalanceLine?.required).toEqual([
      "accountCode",
      "accountName",
      "accountType",
      "debitCents",
      "creditCents",
      "balanceCents",
      "normalBalance",
      "isContra",
    ]);
    expect(schemas.AccountLedger?.required).toEqual([
      "accountCode",
      "accountName",
      "accountType",
      "entries",
      "endingBalanceCents",
    ]);
    expect(schemas.AccountLedger?.properties?.entries).toMatchObject({
      type: "array",
      items: { $ref: "#/components/schemas/AccountLedgerEntry" },
    });
    expect(schemas.AccountLedgerEntry?.required).toEqual([
      "journalEntryId",
      "postedAt",
      "memo",
      "moduleId",
      "recordId",
      "debitCents",
      "creditCents",
      "runningBalanceCents",
      "reversedEntryId",
    ]);
    expect(schemas.AccountLedgerEntry?.properties?.memo).toEqual({ type: ["string", "null"] });
    expect(statementsSchema?.properties?.trialBalance).toEqual({
      $ref: "#/components/schemas/TrialBalance",
    });

    assertAllRefsResolve(spec);
  });

  it("generates dynamic module paths and schemas from purchaseOrdersManifest and capitalContributionsManifest", () => {
    const spec = generateOpenApiSpec([purchaseOrdersManifest, capitalContributionsManifest]);

    // Purchase Orders routes
    expect(spec.paths["/api/modules/purchase-orders/records"]?.get).toBeDefined();
    expect(spec.paths["/api/modules/purchase-orders/records"]?.post).toBeDefined();
    expect(spec.paths["/api/modules/purchase-orders/records/{recordId}"]?.get).toBeDefined();
    expect(spec.paths["/api/modules/purchase-orders/records/{recordId}"]?.patch).toBeDefined();

    for (const transition of purchaseOrdersManifest.transitions) {
      const op =
        spec.paths[`/api/modules/purchase-orders/records/{recordId}/transitions/${transition.id}`]
          ?.post;
      expect(op, `Missing PO transition ${transition.id}`).toBeDefined();
      expect(op?.description).toContain(transition.to);
    }

    const receiveOp =
      spec.paths["/api/modules/purchase-orders/records/{recordId}/transitions/receive"]?.post;
    expect(receiveOp?.description).toContain("1300");
    expect(receiveOp?.description).toContain("2110");

    // Capital Contributions routes
    for (const transition of capitalContributionsManifest.transitions) {
      const op =
        spec.paths[
          `/api/modules/capital-contributions/records/{recordId}/transitions/${transition.id}`
        ]?.post;
      expect(op, `Missing CC transition ${transition.id}`).toBeDefined();
    }

    const fundingOp =
      spec.paths["/api/modules/capital-contributions/records/{recordId}/transitions/record_funding"]
        ?.post;
    expect(fundingOp?.description).toContain("1000");
    expect(fundingOp?.description).toContain("3000");

    // Component schemas for PurchaseOrder
    expect(spec.components.schemas.PurchaseOrderState?.enum).toEqual(
      purchaseOrdersManifest.states.map((s) => s.id),
    );
    expect(spec.components.schemas.PurchaseOrderTransitionId?.enum).toEqual(
      purchaseOrdersManifest.transitions.map((t) => t.id),
    );

    const poDataSchema = spec.components.schemas.PurchaseOrderData;
    expect(poDataSchema).toBeDefined();
    expect(poDataSchema?.required).toContain("poNumber");
    expect(poDataSchema?.required).toContain("vendorName");
    expect(poDataSchema?.properties?.totalAmountCents).toEqual(
      expect.objectContaining({ type: "integer", readOnly: true }),
    );
    expect(poDataSchema?.properties?.costCenter).toEqual(
      expect.objectContaining({
        type: "string",
        enum: ["OPERATIONS", "MANUFACTURING", "ENGINEERING", "WAREHOUSE", "G_AND_A"],
      }),
    );
    expect(poDataSchema?.properties?.expectedDeliveryDate).toEqual(
      expect.objectContaining({ type: "string", format: "date" }),
    );

    const poLineSchema = spec.components.schemas.PurchaseOrderItemsLineItem;
    expect(poLineSchema?.properties?.quantity).toEqual(
      expect.objectContaining({ type: "integer", minimum: 1 }),
    );
    expect(poLineSchema?.properties?.lineTotalCents).toEqual(
      expect.objectContaining({ type: "integer", readOnly: true }),
    );

    // Component schemas for CapitalContribution
    expect(spec.components.schemas.CapitalContributionState?.enum).toEqual([
      "draft",
      "board_approved",
      "funded",
      "cancelled",
    ]);
    expect(
      spec.components.schemas.CapitalContributionItemsLineItem?.properties?.sharesIssued,
    ).toEqual(expect.objectContaining({ type: "integer", minimum: 1 }));
    expect(spec.components.schemas.CreateCapitalContributionRequest).toBeDefined();
    expect(spec.components.schemas.UpdateCapitalContributionRequest).toBeDefined();
    expect(spec.components.schemas.CapitalContributionRecord).toBeDefined();

    assertAllRefsResolve(spec);
    expect(hasLegacyNullableFlag(spec)).toBe(false);
  });
});

describe("buildModuleCatalogSummary", () => {
  it("returns structured catalog metadata across modules", () => {
    const summary = buildModuleCatalogSummary([
      purchaseOrdersManifest,
      capitalContributionsManifest,
    ]);

    expect(summary.moduleCount).toBe(2);
    expect(summary.totalFields).toBe(
      purchaseOrdersManifest.fields.length + capitalContributionsManifest.fields.length,
    );
    expect(summary.totalTransitions).toBe(
      purchaseOrdersManifest.transitions.length + capitalContributionsManifest.transitions.length,
    );
    expect(summary.totalLedgerPostingTransitions).toBe(4);
    expect(summary.uniqueAccountCodes).toEqual(["1000", "1300", "2100", "2110", "3000"]);

    const poEntry = summary.modules.find((m) => m.id === "purchase-orders");
    expect(poEntry).toEqual(
      expect.objectContaining({
        id: "purchase-orders",
        entityName: "PurchaseOrder",
        tableName: "purchase_orders",
        version: "1.0.0",
        stateCount: purchaseOrdersManifest.states.length,
        transitionCount: purchaseOrdersManifest.transitions.length,
        ledgerPostingTransitionCount: 3,
        ledgerHookCount: 3,
        accountCodes: ["1000", "1300", "2100", "2110"],
        fieldCount: purchaseOrdersManifest.fields.length,
      }),
    );
    expect(poEntry?.surfaces.enabled).toEqual(["web", "desktop", "mobile"]);
    expect(poEntry?.surfaces.offlineQueueableTransitions).toEqual(["receive"]);

    const ccEntry = summary.modules.find((m) => m.id === "capital-contributions");
    expect(ccEntry).toEqual(
      expect.objectContaining({
        id: "capital-contributions",
        entityName: "CapitalContribution",
        tableName: "capital_contributions",
        version: "1.0.0",
        ledgerPostingTransitionCount: 1,
        accountCodes: ["1000", "3000"],
      }),
    );
  });

  it("documents POST /api/schedules/run and its result schemas", () => {
    const spec = generateOpenApiSpec([]);
    const op = spec.paths["/api/schedules/run"]?.post;
    expect(op?.operationId).toBe("runScheduledTransitions");
    expect(op?.tags).toEqual(["Schedules"]);
    expect(op?.requestBody?.content["application/json"]?.schema).toEqual({
      $ref: "#/components/schemas/RunSchedulesRequest",
    });
    expect(op?.responses["200"]?.content?.["application/json"]?.schema).toEqual({
      $ref: "#/components/schemas/ScheduledRunResult",
    });
    const { schemas } = spec.components;
    expect(schemas.RunSchedulesRequest?.required).toEqual(["periodId"]);
    expect(schemas.ScheduledRunResult?.required).toEqual([
      "periodId",
      "dryRun",
      "executed",
      "skipped",
    ]);
    expect(schemas.ScheduledRunItem?.required).toEqual([
      "moduleId",
      "recordId",
      "transitionId",
      "journalEntryId",
      "amountCents",
      "completed",
    ]);
    const reasonSchema = schemas.ScheduledRunSkip?.properties?.reason as { enum?: string[] };
    expect(reasonSchema?.enum).toEqual([
      "already_posted_for_period",
      "schedule_complete",
      "not_started",
      "period_locked",
      "forbidden",
      "error",
    ]);
    expect(spec.tags.map((t) => t.name)).toContain("Schedules");
  });
});
