import type { IncomingMessage, ServerResponse } from "node:http";
import { createKernelApp, createRecord, executeTransition } from "@tenon/kernel";
import { PURCHASE_ORDER_SEEDS, purchaseOrdersManifest } from "@tenon/module-purchase-orders";
import { createSimEnvironment } from "@tenon/sim-harness";

type ConnectMiddleware = (
  req: IncomingMessage,
  res: ServerResponse,
  next: () => void,
) => Promise<void>;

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

/**
 * Boots an in-memory PGlite database + immutable @tenon/kernel Hono router
 * for local development in Vite so apps/web exercises real PostgreSQL transactions,
 * double-entry GL postings, period locks, and RBAC checks with zero external setup.
 */
export async function createKernelDevMiddleware(): Promise<ConnectMiddleware> {
  const manifests = [purchaseOrdersManifest];
  const env = await createSimEnvironment(manifests);

  // Seed realistic sample records through the real kernel API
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
    manifests,
    defaultActor: {
      id: "actor_finance_mgr",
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
