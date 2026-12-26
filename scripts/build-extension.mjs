// Build the Chrome extension (extension/README.md) into extension/dist: `npm run build:extension` makes the store build. `-- --dev` adds DEV_KEY and lets a Foxhound on localhost talk to it, and `-- --out <dir>` builds elsewhere.
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { build } from "vite";

const { values } = parseArgs({ options: { dev: { type: "boolean" }, out: { type: "string" } } });
const here = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const out = values.out ?? here("extension/dist");

/** The public half of a throwaway key, which gives an unpacked development build the same id every time. The store assigns the published id. */
const DEV_KEY =
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAuGaYFAkKSkuzD803BsJqNQkLtcz33Mo3vXbjTn95ZiAjOaPyOtCBE97dWuEZpPNs8FNk055XSQMpUxTwAjRHpLul5Jy0sVnq0BdazFoFi6zqg8zizq1c6A61PW0GotZhZDbTXNoqUe8Xt0PtcwDQ8pWz7D4ey4WvUHMtaazOZUkb8MzsqIOEdm2vCdje9m8dKs9KghWgIYZ2l/gLIfe1G5Cyra4d44L7S2/hFJinPYap+JDe9oiHETe490pk6VxRMsPfFW2T0ARYPsavIXV/uPIyPe4Xy17TR1Y6cPa1qQnn2Fhp0dZ+oyELnZc0e0vx1lJdXqXqQfAYhk4ezl/MAwIDAQAB";

await build({
  configFile: false,
  root: here("extension"),
  base: "./",
  publicDir: false,
  logLevel: "warn",
  resolve: { alias: { "~": here("app") } },
  build: {
    outDir: out,
    emptyOutDir: true,
    modulePreload: { polyfill: false },
    rolldownOptions: {
      input: {
        panel: here("extension/panel.html"),
        "service-worker": here("extension/service-worker.ts"),
      },
      output: { entryFileNames: "[name].js" },
    },
  },
});

const manifest = JSON.parse(readFileSync(here("extension/manifest.json"), "utf8"));
if (values.dev) {
  manifest.key = DEV_KEY;
  manifest.externally_connectable.matches.push("http://localhost/*");
}
writeFileSync(`${out}/manifest.json`, JSON.stringify(manifest, null, 2));
cpSync(here("extension/icons"), `${out}/icons`, { recursive: true });
