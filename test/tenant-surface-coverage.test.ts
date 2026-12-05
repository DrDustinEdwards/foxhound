import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// Every merchant page and form is proven against a second merchant, by construction.
//
// One database serves every merchant, so isolation rests on each query naming its account. The
// proof is two tests: multi-account-isolation renders every signed-in page with and without a
// second merchant's rows, and cross-account-actions posts every form with the second merchant's
// ids. This walk fails on any route module under app/routes/app that exports a loader or an
// action one of them does not import AND call, so a new page or form cannot ship without that proof.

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
        loader: exports(source, "loader"),
        action: exports(source, "action"),
      },
    ];
  });
}

/** Whether a module exports `name`, as a function, a const, or through an export list. */
function exports(source: string, name: "loader" | "action"): boolean {
  return new RegExp(
    `export\\s+(async\\s+)?function\\s*\\*?\\s*${name}\\b` +
      `|export\\s+(const|let|var)\\s+${name}\\b` +
      `|export\\s*\\{[^}]*\\b${name}\\b[^}]*\\}`,
  ).test(source);
}

interface RouteModule {
  path: string;
  loader: boolean;
  action: boolean;
}

const modules = routeModules(ROUTES_DIR);

/**
 * The names a proof binds route modules to, by import path: `const x = await import("~/p")` and
 * `x: await import("~/p")` both bind `x`.
 */
function bindings(proof: string): Map<string, string[]> {
  const byPath = new Map<string, string[]>();
  for (const m of proof.matchAll(/(\w+)\s*[:=]\s*await import\("~\/([^"]+)"\)/g)) {
    byPath.set(m[2], [...(byPath.get(m[2]) ?? []), m[1]]);
  }
  return byPath;
}

const LOADER_BINDINGS = bindings(LOADER_PROOF);
const ACTION_BINDINGS = bindings(ACTION_PROOF);

/** The proof imports the module and calls its export (`x.loader`, `routes.x.action`). */
function proves(proof: string, bound: Map<string, string[]>, path: string, member: string) {
  return (bound.get(path) ?? []).some((name) =>
    new RegExp(`\\b${name}\\.${member}\\b`).test(proof),
  );
}

describe("every merchant page and form has a cross-merchant test", () => {
  it("finds the merchant route modules", () => {
    // A walk that found nothing would pass everything below.
    expect(modules.filter((m) => m.loader).length).toBeGreaterThan(30);
    expect(modules.filter((m) => m.action).length).toBeGreaterThan(10);
    expect(LOADER_BINDINGS.size).toBeGreaterThan(30);
    expect(ACTION_BINDINGS.size).toBeGreaterThan(10);
  });

  it("each proof binds a name only once, so a call names one module", () => {
    for (const bound of [LOADER_BINDINGS, ACTION_BINDINGS]) {
      const names = [...bound.values()].flat();
      expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
    }
  });

  it("sees every way a module can export a loader or an action", () => {
    expect(exports("export async function loader({ context }) {}", "loader")).toBe(true);
    expect(exports("export function action() {}", "action")).toBe(true);
    expect(exports("export const loader = async () => null;", "loader")).toBe(true);
    expect(exports("export let action = handler;", "action")).toBe(true);
    expect(exports("export { handle as action, meta };", "action")).toBe(true);
    expect(exports("export default function Page() {}", "loader")).toBe(false);
  });

  it("renders every page with a second merchant present", () => {
    const missing = modules
      .filter((m) => m.loader && !proves(LOADER_PROOF, LOADER_BINDINGS, m.path, "loader"))
      .map((m) => m.path);
    expect(missing, "add these pages to multi-account-isolation.test.ts").toEqual([]);
  });

  it("posts every form with the second merchant's ids", () => {
    const missing = modules
      .filter((m) => m.action && !proves(ACTION_PROOF, ACTION_BINDINGS, m.path, "action"))
      .map((m) => m.path);
    expect(missing, "add these forms to cross-account-actions.test.ts").toEqual([]);
  });
});
