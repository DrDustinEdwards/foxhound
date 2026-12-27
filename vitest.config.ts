import { fileURLToPath } from "node:url";

import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  // .bin font modules load as asset URLs under Node.
  assetsInclude: ["**/*.bin"],
  test: {
    environment: "node",
    // An interrupted Stryker run leaves a full copy of the repo behind.
    exclude: [...configDefaults.exclude, ".stryker-tmp/**", "stripe-app/**"],
    // Inlined so the OAuth library's cloudflare:workers import goes through vite, where vi.mock reaches it.
    server: { deps: { inline: ["@cloudflare/workers-oauth-provider"] } },
  },
  resolve: {
    // Mirrors the tsconfig `~/*` alias.
    alias: {
      "~": fileURLToPath(new URL("./app", import.meta.url)),
    },
  },
});
