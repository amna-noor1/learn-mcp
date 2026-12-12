import path from "node:path";
import { defineConfig } from "vitest/config";

// Live scripts call Neon and Workers AI. They are not part of npm test.
export default defineConfig({
  resolve: {
    alias: {
      "cloudflare:workers": path.resolve("./test/cloudflare-workers-stub.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["test/**/*.live.ts"],
    fileParallelism: false,
    testTimeout: 180000,
    hookTimeout: 180000,
  },
});
