import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    include: ["tests/**/*.test.ts"],
    // Tests never read or write saved data (.data): saved files go to an empty folder of their own
    env: { SINKTRADES_DATA_DIR: path.join(os.tmpdir(), `sinktrades-tests-${process.pid}`) },
  },
});
