import { createKernelApp, createRecord, executeTransition } from "@tenon/kernel";
import { PURCHASE_ORDER_SEEDS, purchaseOrdersManifest } from "@tenon/module-purchase-orders";
import { assertKernelInvariants, createSimEnvironment } from "@tenon/sim-harness";
import { describe, expect, it } from "vitest";

describe("apps/web seeded kernel API workflow", () => {
  it("loads all seeded POs, enforces period lock & RBAC, and posts balanced GL entries", async () => {
    const env = await createSimEnvironment([purchaseOrdersManifest]);
    try {
      for (const seed of PURCHASE_ORDER_SEEDS) {
        await createRecord(
          env.db,
          purchaseOrdersManifest,
          { id: seed.id, data: seed.data, lines: seed.lines },
          { id: "actor_buyer", name: "Marcus Chen", roles: ["buyer"] },
        );
        for (const step of seed.targetTransitions) {
          await executeTransition(env.db, purchaseOrdersManifest, {
            recordId: seed.id,
            transitionId: step.transitionId,
            actor: { id: step.actorId, roles: step.actorRoles },
            reason: step.reason,
          });
        }
      }

      const app = createKernelApp({
        db: env.db,
        manifests: [purchaseOrdersManifest],
        defaultActor: { id: "actor_finance_manager", roles: ["finance_manager"] },
      });

      const financeHeaders = {
        "content-type": "application/json",
        "x-tenon-actor-id": "actor_finance_manager",
        "x-tenon-actor-roles": "finance_manager",
      };

      // Verify all 4 seeded records load cleanly
      for (const seed of PURCHASE_ORDER_SEEDS) {
        const res = await app.request(`/api/modules/purchase-orders/records/${seed.id}`, {
          headers: financeHeaders,
        });
        expect(res.status).toBe(200);
      }

      // Approve PO-2026-1043 (po_seed_003)
      const approveRes = await app.request(
        "/api/modules/purchase-orders/records/po_seed_003/transitions/approve",
        { method: "POST", headers: financeHeaders, body: JSON.stringify({}) },
      );
      expect(approveRes.status).toBe(200);

      // Lock fiscal period -> Receive Goods must be rejected with 423 PERIOD_LOCKED
      const lockRes = await app.request(`/api/periods/${env.defaultPeriodId}`, {
        method: "PATCH",
        headers: financeHeaders,
        body: JSON.stringify({ status: "locked" }),
      });
      expect(lockRes.status).toBe(200);

      const blockedReceive = await app.request(
        "/api/modules/purchase-orders/records/po_seed_003/transitions/receive",
        { method: "POST", headers: financeHeaders, body: JSON.stringify({}) },
      );
      expect(blockedReceive.status).toBe(423);
      const blockedJson = (await blockedReceive.json()) as { error: { code: string } };
      expect(blockedJson.error.code).toBe("PERIOD_LOCKED");

      // Reopen period -> Receive Goods succeeds and posts balanced GL entry
      await app.request(`/api/periods/${env.defaultPeriodId}`, {
        method: "PATCH",
        headers: financeHeaders,
        body: JSON.stringify({ status: "open" }),
      });

      const receiveRes = await app.request(
        "/api/modules/purchase-orders/records/po_seed_003/transitions/receive",
        { method: "POST", headers: financeHeaders, body: JSON.stringify({}) },
      );
      expect(receiveRes.status).toBe(200);

      // Unauthorized guest read must fail with 403 RBAC_DENIED
      const guestRes = await app.request("/api/modules/purchase-orders/records", {
        headers: { "x-tenon-actor-id": "actor_guest", "x-tenon-actor-roles": "guest" },
      });
      expect(guestRes.status).toBe(403);

      // Verify trial balance and full kernel invariants
      const tbRes = await app.request("/api/ledger/trial-balance", { headers: financeHeaders });
      expect(tbRes.status).toBe(200);
      const tb = (await tbRes.json()) as {
        isBalanced: boolean;
        totalDebitCents: number;
        totalCreditCents: number;
      };
      expect(tb.isBalanced).toBe(true);
      expect(tb.totalDebitCents).toBe(tb.totalCreditCents);
      expect(tb.totalDebitCents).toBeGreaterThan(2_743_000);

      await assertKernelInvariants(env.db, [purchaseOrdersManifest]);
    } finally {
      await env.close();
    }
  });
});
