import { defineConfig } from "vitest/config";

// Live scripts call Neon and Workers AI. They are not part of npm test.
export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.live.ts"],
    fileParallelism: false,
    testTimeout: 180000,
    hookTimeout: 180000,
  },
});
