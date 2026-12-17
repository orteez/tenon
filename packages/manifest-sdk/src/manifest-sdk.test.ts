import { describe, expect, it } from "vitest";
import { ModuleManifestSchema, computeDerivedFields, defineModule } from "./index.js";

const validMinimalManifest = {
  id: "sample-orders",
  name: "Sample Orders",
  version: "1.0.0",
  description: "Minimal test module",
  entityName: "SampleOrder",
  tableName: "sample_orders",
  fields: [
    { name: "orderNumber", label: "Order #", type: "string" as const, required: true },
    {
      name: "totalCents",
      label: "Total",
      type: "money" as const,
      readOnly: true,
      computed: { kind: "line_sum" as const, relation: "lines", field: "lineTotalCents" },
    },
  ],
  relations: [
    {
      name: "lines",
      label: "Line Items",
      kind: "line_items" as const,
      lineFields: [
        { name: "sku", label: "SKU", type: "string" as const, required: true },
        { name: "qty", label: "Qty", type: "integer" as const, required: true, min: 1 },
        {
          name: "unitPriceCents",
          label: "Unit Price",
          type: "money" as const,
          required: true,
          min: 1,
        },
        {
          name: "lineTotalCents",
          label: "Line Total",
          type: "money" as const,
          readOnly: true,
          computed: { kind: "multiply" as const, leftField: "qty", rightField: "unitPriceCents" },
        },
      ],
    },
  ],
  states: [
    {
      id: "draft",
      label: "Draft",
      initial: true,
      editableFields: ["orderNumber"],
      editableRelations: ["lines"],
    },
    { id: "posted", label: "Posted", terminal: true },
  ],
  roles: [
    {
      id: "clerk",
      label: "Clerk",
      permissions: ["read" as const, "create" as const, "update" as const, "transition" as const],
    },
  ],
  chartOfAccounts: [
    { code: "1300", name: "Inventory", type: "asset" as const, normalBalance: "debit" as const },
    {
      code: "2100",
      name: "Accounts Payable",
      type: "liability" as const,
      normalBalance: "credit" as const,
    },
  ],
  transitions: [
    {
      id: "post",
      label: "Post",
      from: ["draft"],
      to: "posted",
      allowedRoles: ["clerk"],
      guards: [{ type: "field_positive" as const, field: "totalCents" }],
      ledgerHooks: [
        {
          id: "post_gl",
          descriptionTemplate: "Post {{orderNumber}}",
          entries: [
            {
              accountCode: "1300",
              side: "debit" as const,
              amount: { kind: "field" as const, field: "totalCents" },
            },
            {
              accountCode: "2100",
              side: "credit" as const,
              amount: { kind: "field" as const, field: "totalCents" },
            },
          ],
        },
      ],
    },
  ],
  surfaces: {
    web: {
      primitives: ["CollectionView" as const, "RecordDetail" as const, "StateActionBar" as const],
      collection: {
        title: "Sample Orders",
        columns: ["orderNumber", "state", "totalCents"],
      },
      detail: {
        titleField: "orderNumber",
        sections: [{ id: "main", title: "Details", fields: ["orderNumber", "totalCents"] }],
        lineItemRelation: "lines",
      },
    },
  },
};

describe("@tenon/manifest-sdk", () => {
  it("validates a sound manifest and computes derived fields", () => {
    const manifest = defineModule(validMinimalManifest);
    expect(manifest.id).toBe("sample-orders");

    const computed = computeDerivedFields(
      manifest,
      { orderNumber: "SO-001" },
      {
        lines: [
          { sku: "A1", qty: 3, unitPriceCents: 1500 },
          { sku: "B2", qty: 2, unitPriceCents: 2500 },
        ],
      },
    );
    expect(computed.data.totalCents).toBe(9500);
    expect(computed.lines.lines?.[0]?.lineTotalCents).toBe(4500);
    expect(computed.lines.lines?.[1]?.lineTotalCents).toBe(5000);
  });

  it("rejects manifests with unbalanced side-only ledger hooks", () => {
    const bad = {
      ...validMinimalManifest,
      transitions: [
        {
          ...validMinimalManifest.transitions[0],
          ledgerHooks: [
            {
              id: "bad_hook",
              descriptionTemplate: "Broken",
              entries: [
                {
                  accountCode: "1300",
                  side: "debit" as const,
                  amount: { kind: "field" as const, field: "totalCents" },
                },
                {
                  accountCode: "2100",
                  side: "debit" as const,
                  amount: { kind: "field" as const, field: "totalCents" },
                },
              ],
            },
          ],
        },
      ],
    };
    const res = ModuleManifestSchema.safeParse(bad);
    expect(res.success).toBe(false);
  });

  it("rejects transitions originating from a terminal state", () => {
    const bad = {
      ...validMinimalManifest,
      transitions: [
        ...validMinimalManifest.transitions,
        {
          id: "reopen",
          label: "Reopen",
          from: ["posted"],
          to: "draft",
          allowedRoles: ["clerk"],
        },
      ],
    };
    const res = ModuleManifestSchema.safeParse(bad);
    expect(res.success).toBe(false);
  });
});
