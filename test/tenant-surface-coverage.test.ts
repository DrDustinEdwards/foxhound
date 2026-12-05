import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// Every merchant page and form is proven against a second merchant, by construction.
//
// One database serves every merchant, so isolation rests on each query naming its account. The
// proof is two tests: multi-account-isolation renders every signed-in page with and without a
// second merchant's rows, and cross-account-actions posts every form with the second merchant's
// ids. This walk fails on any route module under app/routes/app that exports a loader or an
// action one of them does not import, so a new page or form cannot ship without that proof.

const ROUTES_DIR = fileURLToPath(new URL("../app/routes/app", import.meta.url));
const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

const LOADER_PROOF = read("./multi-account-isolation.test.ts");
const ACTION_PROOF = read("./cross-account-actions.test.ts");

/** Each route module under `dir`, by its import path (no extension), with what it exports. */
function routeModules(dir: string, prefix = "routes/app"): RouteModule[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      return routeModules(`${dir}/${entry.name}`, `${prefix}/${entry.name}`);
    }
    // *.server.ts files are helpers a route imports, not routes.
    if (!/\.tsx?$/.test(entry.name) || entry.name.includes(".server.")) return [];
    const source = readFileSync(`${dir}/${entry.name}`, "utf8");
    return [
      {
        path: `${prefix}/${entry.name.replace(/\.tsx?$/, "")}`,
        loader: /export (async )?function loader\(/.test(source),
        action: /export (async )?function action\(/.test(source),
      },
    ];
  });
}

interface RouteModule {
  path: string;
  loader: boolean;
  action: boolean;
}

const modules = routeModules(ROUTES_DIR);

const importsModule = (proof: string, path: string) => proof.includes(`"~/${path}"`);

describe("every merchant page and form has a cross-merchant test", () => {
  it("finds the merchant route modules", () => {
    // A walk that found nothing would pass everything below.
    expect(modules.filter((m) => m.loader).length).toBeGreaterThan(30);
    expect(modules.filter((m) => m.action).length).toBeGreaterThan(10);
  });

  it("renders every page with a second merchant present", () => {
    const missing = modules
      .filter((m) => m.loader && !importsModule(LOADER_PROOF, m.path))
      .map((m) => m.path);
    expect(missing, "add these pages to multi-account-isolation.test.ts").toEqual([]);
  });

  it("posts every form with the second merchant's ids", () => {
    const missing = modules
      .filter((m) => m.action && !importsModule(ACTION_PROOF, m.path))
      .map((m) => m.path);
    expect(missing, "add these forms to cross-account-actions.test.ts").toEqual([]);
  });
});
