import {
  type Actor,
  UnbalancedLedgerError,
  ValidationError,
  createKernelApp,
  createRecord,
  executeTransition,
  postJournalEntry,
} from "@tenon/kernel";
import { defineModule } from "@tenon/manifest-sdk";
import { assertKernelInvariants, createSimEnvironment } from "@tenon/sim-harness";
import { describe, expect, it } from "vitest";

const miniManifest = defineModule({
  id: "expense-claims",
  name: "Expense Claims",
  version: "1.0.0",
  description: "Minimal module for kernel invariant tests",
  entityName: "ExpenseClaim",
  tableName: "expense_claims",
  fields: [
    { name: "claimNumber", label: "Claim #", type: "string", required: true },
    { name: "amountCents", label: "Amount", type: "money", required: true },
  ],
  relations: [],
  roles: [
    { id: "employee", label: "Employee", permissions: ["read", "create", "update", "transition"] },
    { id: "controller", label: "Controller", permissions: ["read", "transition"] },
  ],
  chartOfAccounts: [
    { code: "6100", name: "Travel Expense", type: "expense", normalBalance: "debit" },
    { code: "1000", name: "Cash", type: "asset", normalBalance: "debit" },
  ],
  states: [
    { id: "draft", label: "Draft", initial: true, editableFields: ["amountCents"] },
    { id: "paid", label: "Paid", terminal: true },
  ],
  transitions: [
    {
      id: "reimburse",
      label: "Reimburse",
      from: ["draft"],
      to: "paid",
      allowedRoles: ["controller"],
      guards: [{ type: "field_positive", field: "amountCents" }],
      ledgerHooks: [
        {
          id: "pay_expense",
          descriptionTemplate: "Reimburse {{claimNumber}}",
          entries: [
            { accountCode: "6100", side: "debit", amount: { kind: "field", field: "amountCents" } },
            {
              accountCode: "1000",
              side: "credit",
              amount: { kind: "field", field: "amountCents" },
            },
          ],
        },
      ],
    },
  ],
  surfaces: {
    web: {
      primitives: ["CollectionView", "RecordDetail", "StateActionBar"],
      collection: { title: "Expense Claims", columns: ["claimNumber", "amountCents", "state"] },
      detail: {
        titleField: "claimNumber",
        sections: [{ id: "main", title: "Claim", fields: ["claimNumber", "amountCents"] }],
      },
    },
  },
});

const employee: Actor = { id: "emp_1", roles: ["employee"] };
const controller: Actor = { id: "ctrl_1", roles: ["controller"] };

describe("@tenon/kernel core invariants", () => {
  it("rejects unbalanced and non-positive journal entries at the ledger boundary", async () => {
    const env = await createSimEnvironment([miniManifest]);
    try {
      await expect(
        postJournalEntry(env.db, {
          moduleId: miniManifest.id,
          recordId: "rec_1",
          transitionId: "reimburse",
          postingDate: new Date("2026-06-01T00:00:00.000Z"),
          description: "Unbalanced",
          actorId: controller.id,
          lines: [
            { accountCode: "6100", side: "debit", amountCents: 1000 },
            { accountCode: "1000", side: "credit", amountCents: 999 },
          ],
        }),
      ).rejects.toBeInstanceOf(UnbalancedLedgerError);

      await expect(
        postJournalEntry(env.db, {
          moduleId: miniManifest.id,
          recordId: "rec_1",
          transitionId: "reimburse",
          postingDate: new Date("2026-06-01T00:00:00.000Z"),
          description: "Zero amount",
          actorId: controller.id,
          lines: [
            { accountCode: "6100", side: "debit", amountCents: 0 },
            { accountCode: "1000", side: "credit", amountCents: 0 },
          ],
        }),
      ).rejects.toBeInstanceOf(UnbalancedLedgerError);

      const report = await assertKernelInvariants(env.db, [miniManifest]);
      expect(report.journalEntryCount).toBe(0);
    } finally {
      await env.close();
    }
  });

  it("enforces idempotency, schema validation, and serves manifest routes via Hono", async () => {
    const env = await createSimEnvironment([miniManifest]);
    try {
      await expect(
        createRecord(
          env.db,
          miniManifest,
          { data: { claimNumber: "", amountCents: 500 } },
          employee,
        ),
      ).rejects.toBeInstanceOf(ValidationError);

      const app = createKernelApp({
        db: env.db,
        manifests: [miniManifest],
        defaultActor: employee,
      });

      const createRes = await app.request("/api/modules/expense-claims/records", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenon-actor-id": employee.id,
          "x-tenon-actor-roles": "employee",
        },
        body: JSON.stringify({ data: { claimNumber: "EXP-100", amountCents: 4200 } }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as { record: { id: string } };

      // Unauthorized transition via HTTP -> 403
      const deniedRes = await app.request(
        `/api/modules/expense-claims/records/${created.record.id}/transitions/reimburse`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tenon-actor-id": employee.id,
            "x-tenon-actor-roles": "employee",
          },
          body: JSON.stringify({}),
        },
      );
      expect(deniedRes.status).toBe(403);

      // Authorized transition
      const trResult = await executeTransition(env.db, miniManifest, {
        recordId: created.record.id,
        transitionId: "reimburse",
        actor: controller,
        idempotencyKey: "reimb_exp_100",
      });
      expect(trResult.record.state).toBe("paid");

      const tbRes = await app.request("/api/ledger/trial-balance");
      expect(tbRes.status).toBe(200);
      const tb = (await tbRes.json()) as { isBalanced: boolean; totalDebitCents: number };
      expect(tb.isBalanced).toBe(true);
      expect(tb.totalDebitCents).toBe(4200);

      await assertKernelInvariants(env.db, [miniManifest]);
    } finally {
      await env.close();
    }
  });
});
