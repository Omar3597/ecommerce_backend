import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(__dirname, "src") },
  },
  test: {
    globals: true,
    fileParallelism: false,
    environment: "node",
    setupFiles: ["./test/utils/setup.ts"],
  },
});
