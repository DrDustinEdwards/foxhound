import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { auditRuns } from "~/db/schema";

import { NOW, seedAccount, setup } from "./helpers/audit-monthly";

const { runAuditNow } = await import("~/lib/audit/run-now.server");

// A signed-in merchant's Run audit reads Stripe through the account's own connection, never through Stripe Connect.
// Stripe's app review rejected Foxhound 1.0.0 for a signed-in button that led to Connect instead of the app install.

describe("runAuditNow", () => {
  it("audits the account on its own connection and saves the run as the merchant's", async () => {
    const { db, env, stripeCalls } = setup();
    await seedAccount(db, "acct_linked");

    const run = await runAuditNow(env, db, "acct_linked", NOW);

    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(stripeCalls.n).toBeGreaterThan(0);
    const [row] = await db.select().from(auditRuns).where(eq(auditRuns.id, run.runId));
    expect(row?.accountId).toBe("acct_linked");
    expect(row?.isAuthenticated).toBe(true);
  });

  it("reads nothing and says so when the account has no connection", async () => {
    const { db, env, stripeCalls } = setup();
    await seedAccount(db, "acct_unlinked", {}, { connect: false });

    expect(await runAuditNow(env, db, "acct_unlinked", NOW)).toEqual({
      ok: false,
      reason: "no_connection",
    });
    expect(stripeCalls.n).toBe(0);
  });
});

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("no signed-in screen leads to the anonymous audit's Stripe Connect page", () => {
  it("app/routes/app, app/components/audit and the console panels never name /audit/connect", () => {
    const files = [
      ...sources("app/routes/app"),
      ...sources("app/components/audit"),
      "app/components/console-panels.tsx",
    ];
    const offenders = files.filter((f) => readFileSync(f, "utf8").includes("/audit/connect"));
    expect(offenders).toEqual([]);
  });
});

describe("the marketing Connect Stripe button", () => {
  it("installs the Stripe App at /connect, never the free audit's Stripe Connect grant", () => {
    const src = readFileSync("app/components/marketing-card.tsx", "utf8");
    expect(src).toContain('to="/connect"');
    expect(src).not.toMatch(/to="\/audit/);
  });
});

describe("the free audit's Stripe Connect grant", () => {
  it("is never labeled Connect Stripe, which on this site means the Stripe App install", () => {
    for (const file of [
      "app/routes/audit.tsx",
      "app/routes/audit/connect.tsx",
      "app/lib/marketing/audit-copy.ts",
    ]) {
      expect(readFileSync(file, "utf8"), file).not.toContain("Connect Stripe");
    }
  });
});
