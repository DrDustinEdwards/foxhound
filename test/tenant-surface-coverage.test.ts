import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { parseAst } from "vite";
import { describe, expect, it } from "vitest";

// Every merchant page and form is proven against a second merchant, by construction.
//
// One database serves every merchant, so isolation rests on each query naming its account. The
// proof is two tests: multi-account-isolation renders every signed-in page with and without a
// second merchant's rows, and cross-account-actions posts every form with the second merchant's
// ids. This walk fails on any route module under app/routes/app that exports a loader or an
// action one of them does not import AND call, so a new page or form cannot ship without that proof.

const ROUTES_DIR = fileURLToPath(new URL("../app/routes/app", import.meta.url));
// A proof is read as a syntax tree, so a name in a comment or a string proves nothing.
const read = (relative: string) =>
  parseAst(readFileSync(new URL(relative, import.meta.url), "utf8"), { lang: "ts" });

const LOADER_PROOF = proofOf(read("./multi-account-isolation.test.ts"), "loader");
const ACTION_PROOF = proofOf(read("./cross-account-actions.test.ts"), "action");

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

type Node = { type: string; [key: string]: unknown };

/** Every node in a syntax tree, depth first, each with its parent. */
function* walk(node: unknown, parent: Node | null = null): Generator<[Node, Node | null]> {
  if (Array.isArray(node)) {
    for (const child of node) yield* walk(child, parent);
    return;
  }
  if (!node || typeof node !== "object" || typeof (node as Node).type !== "string") return;
  yield [node as Node, parent];
  for (const value of Object.values(node)) yield* walk(value, node as Node);
}

function nameOf(node: unknown): string | undefined {
  const n = node as Node | undefined;
  if (n?.type === "Identifier") return n.name as string;
  // `routes.x` and `detailRoutes.x` name the module `x`.
  if (n?.type === "MemberExpression") return nameOf(n.property);
  return undefined;
}

/** The import path an `await import("~/p")` loads, if `node` is one. */
function importedPath(node: unknown): string | undefined {
  const n = node as Node | undefined;
  const source = (n?.type === "AwaitExpression" ? (n.argument as Node) : undefined)?.source as
    | Node
    | undefined;
  const value = source?.value;
  return typeof value === "string" && value.startsWith("~/") ? value.slice(2) : undefined;
}

/**
 * What a proof covers: the route modules it binds (`const x = await import("~/p")` or
 * `x: await import("~/p")`), by the name each is bound to, and the bound names whose `member`
 * (loader or action) it hands to a call or puts in a case (`call(x.loader, …)`,
 * `action: routes.x.action`). A bare mention, or one in a comment, is not a use.
 */
function proofOf(tree: unknown, member: string) {
  const bound = new Map<string, string[]>();
  const used = new Set<string>();
  for (const [node, parent] of walk(tree)) {
    const path =
      node.type === "VariableDeclarator"
        ? importedPath(node.init)
        : node.type === "Property"
          ? importedPath(node.value)
          : undefined;
    const name = nameOf(node.type === "VariableDeclarator" ? node.id : node.key);
    if (path && name) bound.set(path, [...(bound.get(path) ?? []), name]);

    if (node.type === "MemberExpression" && nameOf(node.property) === member) {
      const handed =
        (parent?.type === "CallExpression" && (parent.arguments as Node[]).includes(node)) ||
        (parent?.type === "Property" && parent.value === node);
      const owner = nameOf(node.object);
      if (handed && owner) used.add(owner);
    }
  }
  return { bound, used };
}

/** The proof binds the module and uses its export in a case. */
function proves(proof: ReturnType<typeof proofOf>, path: string): boolean {
  return (proof.bound.get(path) ?? []).some((name) => proof.used.has(name));
}

describe("every merchant page and form has a cross-merchant test", () => {
  it("finds the merchant route modules", () => {
    // A walk that found nothing would pass everything below.
    expect(modules.filter((m) => m.loader).length).toBeGreaterThan(30);
    expect(modules.filter((m) => m.action).length).toBeGreaterThan(10);
    expect(LOADER_PROOF.bound.size).toBeGreaterThan(30);
    expect(ACTION_PROOF.bound.size).toBeGreaterThan(10);
  });

  it("counts only a loader or action that a case uses", () => {
    const proof = proofOf(
      parseAst(
        [
          'const a = await import("~/routes/app/a");',
          'const b = await import("~/routes/app/b");',
          'const routes = { c: await import("~/routes/app/c") };',
          "// b.loader in a comment",
          "void b.loader;",
          "call(a.loader, ctx);",
          "const CASES = [{ action: routes.c.loader }];",
        ].join("\n"),
        { lang: "ts" },
      ),
      "loader",
    );
    expect(proves(proof, "routes/app/a")).toBe(true);
    expect(proves(proof, "routes/app/b")).toBe(false);
    expect(proves(proof, "routes/app/c")).toBe(true);
  });

  it("each proof binds a name only once, so a call names one module", () => {
    for (const { bound } of [LOADER_PROOF, ACTION_PROOF]) {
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
      .filter((m) => m.loader && !proves(LOADER_PROOF, m.path))
      .map((m) => m.path);
    expect(missing, "add these pages to multi-account-isolation.test.ts").toEqual([]);
  });

  it("posts every form with the second merchant's ids", () => {
    const missing = modules
      .filter((m) => m.action && !proves(ACTION_PROOF, m.path))
      .map((m) => m.path);
    expect(missing, "add these forms to cross-account-actions.test.ts").toEqual([]);
  });
});
