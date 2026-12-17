import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@tenon/manifest-sdk": path.resolve(__dirname, "packages/manifest-sdk/src/index.ts"),
      "@tenon/kernel": path.resolve(__dirname, "packages/kernel/src/index.ts"),
      "@tenon/sim-harness": path.resolve(__dirname, "packages/sim-harness/src/index.ts"),
      "@tenon/module-purchase-orders": path.resolve(
        __dirname,
        "packages/modules/purchase-orders/src/index.ts",
      ),
    },
  },
  test: {
    environment: "node",
    include: ["packages/**/*.test.ts", "apps/**/*.test.ts", "apps/**/*.test.tsx"],
    testTimeout: 60_000,
    hookTimeout: 30_000,
  },
});
