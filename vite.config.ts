import { reactRouter } from "@react-router/dev/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { nativeBuiltins } from "@dustinedwards/devkit/vite/native-builtins";
import { siteScript } from "@dustinedwards/devkit/vite/site-script";
import { fileURLToPath } from "node:url";

import { defineConfig } from "vite";

export default defineConfig({
  resolve: {
    tsconfigPaths: true,
    // email-preview.server.ts turns off sanitize-html's style parsing, so the stub keeps postcss out of the Worker.
    alias: {
      postcss: fileURLToPath(new URL("./app/lib/recovery/postcss-stub.ts", import.meta.url)),
    },
  },
  // cf deploys the Worker unbundled, so minify here; names kept for stack traces and err.constructor.name.
  environments: {
    ssr: {
      build: { minify: true, sourcemap: true, rolldownOptions: { output: { keepNames: true } } },
    },
  },
  plugins: [
    // First: stubs React's unused legacy string renderer in production.
    nativeBuiltins(),
    cloudflare({ viteEnvironment: { name: "ssr" } }),
    reactRouter(),
    // /site.js and its islands, the only script a public marketing page runs.
    siteScript({ toolbar: false }),
  ],
});
