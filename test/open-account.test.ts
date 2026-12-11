import { describe, expect, it } from "vitest";

import { authContext, type AuthContext } from "~/lib/auth/context";
import { safeOpenTarget } from "~/lib/nav/open-path";
import { loader } from "~/routes/app/open";

// /open when the session is already on the link's account: it goes straight on, and only to a path on this site.
// What it answers for another account is proven in multi-account-isolation.test.ts.

const membership = (accountId: string, accountName: string) =>
  ({ accountId, accountName }) as AuthContext["membership"];
const auth = {
  activeAccountId: "a_live",
  membership: membership("a_live", "Acme"),
  memberships: [membership("a_live", "Acme"), membership("a_test", "Acme (test)")],
} as AuthContext;

function open(search: string) {
  const context = { get: (key: unknown) => (key === authContext ? auth : undefined) };
  return loader({
    request: new Request(`https://foxhoundapp.com/open${search}`),
    context,
  } as never) as Response;
}

describe("/open", () => {
  it("goes straight to the page when the session is already on that account", () => {
    const res = open(`?account=a_live&to=${encodeURIComponent("/disputes/d_1")}`);
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/disputes/d_1");
  });

  it("never leaves the site: a target that is not a path here becomes the console", () => {
    expect(safeOpenTarget("/settings/email?tab=1")).toBe("/settings/email?tab=1");
    // A browser drops a tab or newline from a Location, so "/\t/evil.example" would open //evil.example.
    // A dot segment collapses the same way: "/..//evil.example" resolves to //evil.example.
    const elsewhere = [
      "//evil.example",
      "/\\evil.example",
      "/\t/evil.example",
      "/\n/evil.example",
      "/..//evil.example",
      "/.//evil.example",
      "/%2e%2e//evil.example",
    ];
    for (const to of [...elsewhere, "https://evil.example", "", null]) {
      expect(safeOpenTarget(to)).toBe("/console");
    }
    expect(open("?to=//evil.example").headers.get("Location")).toBe("/console");
    expect(open(`?to=${encodeURIComponent("/..//evil.example")}`).headers.get("Location")).toBe(
      "/console",
    );
  });
});
