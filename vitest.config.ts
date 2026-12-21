import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    testTimeout: 30000, // CLI tests spawn node+tsx subprocesses; parallel files make 5s too tight
    exclude: ["sample-app/**", "node_modules/**", "dist/**", "test/bench/review/set/**"],
    setupFiles: ["test/setup-env.ts"], // removes GitHub runner variables (see the file)
  },
});
