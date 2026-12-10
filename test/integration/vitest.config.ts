import { defineConfig } from "vitest/config";

// Manual run only: npm run test:integration. It starts a real claude Session.
export default defineConfig({
  test: { include: ["test/integration/**/*.test.ts"], testTimeout: 120_000, hookTimeout: 30_000 },
});
