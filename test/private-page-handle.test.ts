import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import routes from "~/routes";

// A private page sends PRIVATE_PAGE_HEADERS and carries no Web Analytics beacon. Every page leaves with no-transform, so
// the edge adds no beacon anywhere and root.tsx writes it, except where a matched route says `privatePage`. A route that
// takes the headers and forgets the handle would be counted, so the two are checked together.

interface RouteConfigEntry {
  file: string;
  children?: RouteConfigEntry[];
}
const files = (entries: RouteConfigEntry[]): string[] =>
  entries.flatMap((entry) => [entry.file, ...(entry.children ? files(entry.children) : [])]);

describe("private pages", () => {
  it("every route that sends PRIVATE_PAGE_HEADERS says privatePage in its handle", () => {
    const privateRoutes = files(routes).filter((file) =>
      readFileSync(fileURLToPath(new URL(`../app/${file}`, import.meta.url)), "utf8").includes(
        "PRIVATE_PAGE_HEADERS",
      ),
    );
    expect(privateRoutes.length).toBeGreaterThan(0);
    const unmarked = privateRoutes.filter(
      (file) =>
        !/export const handle = \{[^}]*privatePage: true[^}]*\}/.test(
          readFileSync(fileURLToPath(new URL(`../app/${file}`, import.meta.url)), "utf8"),
        ),
    );
    expect(unmarked).toEqual([]);
  });

  it("the audit results, which name one merchant's Stripe account and figures, carry no beacon", async () => {
    const { handle } = await import("~/routes/audit/results");
    expect(handle).toMatchObject({ privatePage: true });
  });
});
