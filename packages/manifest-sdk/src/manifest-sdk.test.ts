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

  describe("straight_line amounts and scheduled transitions", () => {
    const scheduledBase = {
      ...validMinimalManifest,
      fields: [
        ...validMinimalManifest.fields,
        { name: "months", label: "Months", type: "integer" as const },
        { name: "coverageStart", label: "Start", type: "date" as const },
        { name: "coverageEnd", label: "End", type: "date" as const },
      ],
      states: [
        validMinimalManifest.states[0],
        { id: "active", label: "Active" },
        { id: "posted", label: "Posted", terminal: true },
      ],
    };

    function withAmortize(
      amount: Record<string, unknown>,
      transitionOverrides: Record<string, unknown> = {},
    ) {
      return {
        ...scheduledBase,
        transitions: [
          { ...validMinimalManifest.transitions[0], to: "active" },
          {
            id: "amortize",
            label: "Amortize",
            from: ["active"],
            to: "active",
            allowedRoles: ["clerk"],
            schedule: { cadence: "monthly", completesTo: "posted" },
            ledgerHooks: [
              {
                id: "amortize_gl",
                descriptionTemplate: "Amortize",
                entries: [
                  { accountCode: "2100", side: "debit", amount },
                  { accountCode: "1300", side: "credit", amount },
                ],
              },
            ],
            ...transitionOverrides,
          },
        ],
      };
    }

    function issueMessages(input: unknown): string[] {
      const res = ModuleManifestSchema.safeParse(input);
      return res.success ? [] : res.error.issues.map((i) => i.message);
    }

    it("accepts straight_line over a date range and over an installments field", () => {
      const byDates = defineModule(
        withAmortize({
          kind: "straight_line",
          totalField: "totalCents",
          startField: "coverageStart",
          endField: "coverageEnd",
        }) as never,
      );
      expect(byDates.transitions[1]?.schedule).toEqual({
        cadence: "monthly",
        completesTo: "posted",
      });
      expect(
        issueMessages(
          withAmortize({
            kind: "straight_line",
            totalField: "totalCents",
            installmentsField: "months",
          }),
        ),
      ).toEqual([]);
    });

    it("requires exactly one of installmentsField or startField+endField", () => {
      expect(
        issueMessages(withAmortize({ kind: "straight_line", totalField: "totalCents" })),
      ).toContain(
        "Ledger straight_line must set installmentsField OR both startField and endField",
      );
      expect(
        issueMessages(
          withAmortize({
            kind: "straight_line",
            totalField: "totalCents",
            installmentsField: "months",
            startField: "coverageStart",
            endField: "coverageEnd",
          }),
        ),
      ).toContain(
        "Ledger straight_line must set exactly one of installmentsField OR startField+endField, not both",
      );
      expect(
        issueMessages(
          withAmortize({
            kind: "straight_line",
            totalField: "totalCents",
            startField: "coverageStart",
          }),
        ),
      ).toContain("Ledger straight_line startField and endField must be set together");
    });

    it("validates straight_line field existence and types", () => {
      const msgs = issueMessages(
        withAmortize({
          kind: "straight_line",
          totalField: "missingTotal",
          startField: "orderNumber",
          endField: "coverageEnd",
        }),
      );
      expect(msgs).toContain(
        'Ledger straight_line totalField references unknown field "missingTotal"',
      );
      expect(msgs).toContain(
        'Ledger straight_line startField "orderNumber" must be a field of type date or datetime (got string)',
      );
      expect(
        issueMessages(
          withAmortize({
            kind: "straight_line",
            totalField: "totalCents",
            installmentsField: "coverageEnd",
          }),
        ),
      ).toContain(
        'Ledger straight_line installmentsField "coverageEnd" must be a field of type integer (got date)',
      );
    });

    it("requires scheduled transitions to be self-loops with a valid completesTo", () => {
      const amount = {
        kind: "straight_line",
        totalField: "totalCents",
        installmentsField: "months",
      };
      expect(issueMessages(withAmortize(amount, { to: "posted" }))).toContain(
        'Scheduled transition "amortize" must be a self-loop: "from" must include its "to" state "posted"',
      );
      expect(
        issueMessages(
          withAmortize(amount, { schedule: { cadence: "monthly", completesTo: "nowhere" } }),
        ),
      ).toContain('Scheduled transition "amortize" references unknown completesTo state "nowhere"');
      expect(
        issueMessages(withAmortize(amount, { schedule: { cadence: "weekly" } })).length,
      ).toBeGreaterThan(0);
    });
  });
});
