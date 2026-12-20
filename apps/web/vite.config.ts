import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { type Plugin, defineConfig } from "vite";

function tenonKernelPlugin(): Plugin {
  return {
    name: "tenon-kernel-dev-api",
    async configureServer(server) {
      const mod = (await server.ssrLoadModule("/src/server/kernel-middleware.ts")) as {
        createKernelDevMiddleware: () => Promise<
          (req: unknown, res: unknown, next: () => void) => Promise<void>
        >;
      };
      const handler = await mod.createKernelDevMiddleware();
      server.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith("/api/")) {
          next();
          return;
        }
        void handler(req, res, next);
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), tenonKernelPlugin()],
  resolve: {
    alias: {
      "@tenon/manifest-sdk": path.resolve(__dirname, "../../packages/manifest-sdk/src/index.ts"),
      "@tenon/kernel": path.resolve(__dirname, "../../packages/kernel/src/index.ts"),
      "@tenon/sim-harness": path.resolve(__dirname, "../../packages/sim-harness/src/index.ts"),
      "@tenon/module-purchase-orders": path.resolve(
        __dirname,
        "../../packages/modules/purchase-orders/src/index.ts",
      ),
      "@tenon/module-sales-invoices": path.resolve(
        __dirname,
        "../../packages/modules/sales-invoices/src/index.ts",
      ),
      "@tenon/module-inventory-adjustments": path.resolve(
        __dirname,
        "../../packages/modules/inventory-adjustments/src/index.ts",
      ),
      "@tenon/module-expense-reports": path.resolve(
        __dirname,
        "../../packages/modules/expense-reports/src/index.ts",
      ),
      "@tenon/module-payroll-runs": path.resolve(
        __dirname,
        "../../packages/modules/payroll-runs/src/index.ts",
      ),
      "@tenon/module-capital-contributions": path.resolve(
        __dirname,
        "../../packages/modules/capital-contributions/src/index.ts",
      ),
      "@tenon/module-fixed-assets": path.resolve(
        __dirname,
        "../../packages/modules/fixed-assets/src/index.ts",
      ),
      "@tenon/module-deferred-revenue": path.resolve(
        __dirname,
        "../../packages/modules/deferred-revenue/src/index.ts",
      ),
      "@tenon/module-vendor-credits": path.resolve(
        __dirname,
        "../../packages/modules/vendor-credits/src/index.ts",
      ),
      "@tenon/module-notes-payable": path.resolve(
        __dirname,
        "../../packages/modules/notes-payable/src/index.ts",
      ),
      "@tenon/module-prepaid-expenses": path.resolve(
        __dirname,
        "../../packages/modules/prepaid-expenses/src/index.ts",
      ),
    },
  },
});
