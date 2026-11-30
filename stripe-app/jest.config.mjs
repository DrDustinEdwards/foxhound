import UIExtensionsConfig from "@stripe/ui-extension-tools/jest.config.ui-extension.mjs";

export default {
  ...UIExtensionsConfig,
  transform: {
    ...UIExtensionsConfig.transform,
    "^.+\\.[tj]sx?$": ["ts-jest", { tsconfig: { module: "commonjs" } }],
  },
  // Stripe's SDK and remote-ui ship ES modules, so they are transformed. pnpm keeps each package under
  // node_modules/.pnpm/<pkg>/node_modules/, so the pattern allows that prefix before their names.
  transformIgnorePatterns: [
    "/node_modules/(?!(\\.pnpm/[^/]+/node_modules/)?(@stripe/ui-extension-sdk|@remote-ui)/)",
  ],
  collectCoverageFrom: ["src/**/*.{ts,tsx}", "!src/**/*.d.ts", "!src/test-helpers.ts"],
  coverageThreshold: {
    global: { statements: 100, branches: 100, functions: 100, lines: 100 },
  },
};
