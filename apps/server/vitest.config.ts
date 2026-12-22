import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Registers the hosted-cloud plugin when src/cloud/ exists (MNX-083); a no-op in the
    // open-source tree, where tests run against the community defaults.
    setupFiles: ["./src/test/editionSetup.ts"],
  },
});
