// Build the extension into extension/dist (extension/README.md), for Chrome and Edge. `-- --firefox` builds Firefox's into extension/dist-firefox; `-- --dev` adds DEV_KEY and allows a localhost Foxhound; `-- --out <dir>` builds elsewhere.
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { build } from "vite";

const { values } = parseArgs({
  options: { dev: { type: "boolean" }, firefox: { type: "boolean" }, out: { type: "string" } },
});
const here = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const out = values.out ?? here(values.firefox ? "extension/dist-firefox" : "extension/dist");

/** A throwaway public key giving an unpacked dev build a stable id. The store assigns the published one. */
const DEV_KEY =
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAuGaYFAkKSkuzD803BsJqNQkLtcz33Mo3vXbjTn95ZiAjOaPyOtCBE97dWuEZpPNs8FNk055XSQMpUxTwAjRHpLul5Jy0sVnq0BdazFoFi6zqg8zizq1c6A61PW0GotZhZDbTXNoqUe8Xt0PtcwDQ8pWz7D4ey4WvUHMtaazOZUkb8MzsqIOEdm2vCdje9m8dKs9KghWgIYZ2l/gLIfe1G5Cyra4d44L7S2/hFJinPYap+JDe9oiHETe490pk6VxRMsPfFW2T0ARYPsavIXV/uPIyPe4Xy17TR1Y6cPa1qQnn2Fhp0dZ+oyELnZc0e0vx1lJdXqXqQfAYhk4ezl/MAwIDAQAB";

const shared = {
  configFile: false,
  root: here("extension"),
  base: "./",
  publicDir: false,
  logLevel: "warn",
  resolve: { alias: { "~": here("app") } },
};

await build({
  ...shared,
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
if (values.firefox) {
  // A content script is a plain script, so it is built alone, with what it imports inside.
  await build({
    ...shared,
    build: {
      outDir: out,
      emptyOutDir: false,
      lib: {
        entry: fileURLToPath(new URL("../extension/page-link.ts", import.meta.url)),
        formats: ["iife"],
        name: "pageLink",
        fileName: () => "page-link.js",
      },
    },
  });
  forFirefox(manifest);
}
if (values.dev) {
  if (values.firefox) manifest.content_scripts[0].matches.push("http://localhost/*");
  else {
    manifest.key = DEV_KEY;
    manifest.externally_connectable.matches.push("http://localhost/*");
  }
}
writeFileSync(`${out}/manifest.json`, JSON.stringify(manifest, null, 2));
cpSync(here("extension/icons"), `${out}/icons`, { recursive: true });

/** Firefox has a sidebar for the side panel, an event page for the worker, and no way for a page to call an extension. */
function forFirefox(manifest) {
  const { matches } = manifest.externally_connectable;
  delete manifest.externally_connectable;
  delete manifest.side_panel;
  delete manifest.minimum_chrome_version;
  manifest.permissions = manifest.permissions.filter((name) => name !== "sidePanel");
  manifest.action.default_area = "navbar";
  // Captures are kept on the computer, and Mozilla allows nothing from a private window to be stored.
  manifest.incognito = "not_allowed";
  manifest.background = { scripts: ["service-worker.js"], type: "module" };
  manifest.sidebar_action = {
    default_title: "Foxhound",
    default_panel: "panel.html",
    default_icon: manifest.icons,
    open_at_install: false,
  };
  manifest.content_scripts = [{ matches, js: ["page-link.js"], run_at: "document_start" }];
  manifest.browser_specific_settings = {
    gecko: {
      id: "extension@foxhoundapp.com",
      // The first, with 140 on desktop alone, to say this in the install prompt: a picture the merchant sends to their
      // own Foxhound account leaves the browser.
      strict_min_version: "142.0",
      data_collection_permissions: {
        required: ["websiteContent", "browsingActivity", "personalCommunications"],
      },
    },
  };
}
