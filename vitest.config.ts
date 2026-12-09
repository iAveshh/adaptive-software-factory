import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    exclude: ["sample-app/**", "node_modules/**", "dist/**"],
  },
});
