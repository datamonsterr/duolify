import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["scripts/studio/*.browser.ts"], testTimeout: 20_000 },
});
