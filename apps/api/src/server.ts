import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { z } from "zod";
import {
  type TenonApiRuntime,
  type TenonApiServerOptions,
  createTenonApiServer,
} from "./bootstrap.js";

export const DEFAULT_API_PORT = 3001;

const PortSchema = z.coerce.number().int().min(0).max(65535);

export function parseServerPort(rawPort: string | number | undefined): number {
  if (rawPort === undefined || rawPort === "") {
    return DEFAULT_API_PORT;
  }
  const parsed = PortSchema.safeParse(rawPort);
  if (!parsed.success) {
    throw new Error(
      `Invalid PORT value "${String(rawPort)}": expected integer between 0 and 65535`,
    );
  }
  return parsed.data;
}

let sharedRuntimePromise: Promise<TenonApiRuntime> | undefined;

/**
 * Lazily initializes and returns the singleton standalone API runtime.
 */
export function getSharedApiRuntime(options?: TenonApiServerOptions): Promise<TenonApiRuntime> {
  if (!sharedRuntimePromise) {
    sharedRuntimePromise = createTenonApiServer(options);
  }
  return sharedRuntimePromise;
}

/**
 * Closes and resets the singleton standalone API runtime if initialized.
 */
export async function closeSharedApiRuntime(): Promise<void> {
  if (!sharedRuntimePromise) {
    return;
  }
  const runtime = await sharedRuntimePromise;
  sharedRuntimePromise = undefined;
  await runtime.close();
}

/**
 * Standard Web Fetch handler compatible with `Bun.serve` and Fetch-based runtimes.
 */
export async function fetch(request: Request): Promise<Response> {
  const runtime = await getSharedApiRuntime();
  return runtime.app.fetch(request);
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

export interface NodeHttpServerHandle {
  server: Server;
  port: number;
  hostname: string;
  runtime: TenonApiRuntime;
  close: () => Promise<void>;
}

/**
 * Starts a standalone Node.js `http.Server` bridging requests into the Hono runtime.
 */
export async function startNodeHttpServer(options?: {
  port?: number;
  hostname?: string;
  serverOptions?: TenonApiServerOptions;
}): Promise<NodeHttpServerHandle> {
  const requestedPort = options?.port ?? parseServerPort(process.env.PORT);
  const hostname = options?.hostname ?? "0.0.0.0";
  const runtime = await createTenonApiServer(options?.serverOptions);

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      try {
        const host = req.headers.host ?? `localhost:${String(requestedPort)}`;
        const url = `http://${host}${req.url ?? "/"}`;
        const headers = new Headers();
        for (const [key, value] of Object.entries(req.headers)) {
          if (Array.isArray(value)) {
            for (const item of value) {
              headers.append(key, item);
            }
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

        const webResponse = await runtime.app.fetch(webRequest);
        res.statusCode = webResponse.status;
        webResponse.headers.forEach((value, key) => {
          res.setHeader(key, value);
        });
        const responseBuffer = Buffer.from(await webResponse.arrayBuffer());
        res.end(responseBuffer);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Internal server error";
        res.statusCode = 500;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ error: { code: "INTERNAL_ERROR", message } }));
      }
    })();
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(requestedPort, hostname, () => {
        server.off("error", reject);
        resolve();
      });
    });
  } catch (error) {
    await runtime.close();
    throw error;
  }

  const address = server.address() as AddressInfo | string | null;
  const boundPort = address !== null && typeof address === "object" ? address.port : requestedPort;

  const close = async (): Promise<void> => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => {
        if (err) {
          reject(err);
          return;
        }
        resolve();
      });
    });
    await runtime.close();
  };

  return {
    server,
    port: boundPort,
    hostname,
    runtime,
    close,
  };
}

export const port = parseServerPort(process.env.PORT);

/**
 * Default Bun-compatible server export (`bun run src/server.ts`).
 */
export default {
  port,
  fetch,
};
