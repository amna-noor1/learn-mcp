import path from "node:path";
import { defineConfig } from "vitest/config";

// remoteBindings is false. Unit tests and CI stay in Node and do not call Workers AI.
const remoteBindings = false;

export default defineConfig({
  resolve: {
    alias: {
      "cloudflare:workers": path.resolve("./test/cloudflare-workers-stub.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["test/**/*.test.ts", "test/**/*.test.tsx"],
    fileParallelism: false,
    testTimeout: 120000,
    hookTimeout: 120000,
    poolOptions: {
      workers: { remoteBindings },
    },
  },
});
