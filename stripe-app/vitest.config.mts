import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Stripe's SDK testing matchers register through the global expect.
    globals: true,
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/**/*.d.ts", "src/**/*.test.{ts,tsx}", "src/test-helpers.ts"],
      thresholds: { statements: 100, branches: 100, functions: 100, lines: 100 },
    },
  },
});
