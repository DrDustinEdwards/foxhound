import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import registryEntry from "../server.json";
import { siteLink } from "../extension/site-link";
import { countSignupSources } from "~/lib/admin/users.server";
import { userHooks } from "~/lib/auth/auth.server";
import { MCP_SERVER_INFO } from "~/lib/mcp/server";
import { deleteStaleSignupSourceHolds, holdSignupSource } from "~/lib/signup-source.server";
import { integrationVia, sourceOfMcpClient, VIA_COOKIE, viaOf } from "~/lib/signup-source";
import { accountMembers, accounts, signupSourceHolds, stripeConnections, user } from "~/db";

import { createInMemoryDb, d1Over } from "./helpers/inmemory-db";
import { addAccount, addConnection } from "./helpers/seed";

const page = (path: string, cookie?: string) =>
  new Request(`https://foxhoundapp.com${path}`, cookie ? { headers: { cookie } } : undefined);
const ok = () => new Response("page", { headers: { "Cache-Control": "public, max-age=0" } });

describe("the ?via= cookie", () => {
  it("is set for a known source, and the page is then nobody else's", () => {
    const tagged = integrationVia.remember(page("/pricing?via=woocommerce"), ok());
    expect(tagged.headers.get("Set-Cookie")).toContain(`${VIA_COOKIE}=woocommerce`);
    expect(tagged.headers.get("Set-Cookie")).toContain("Max-Age=2592000");
    expect(tagged.headers.get("Cache-Control")).toContain("no-transform");
    expect(tagged.headers.get("Cache-Control")).toContain("no-store");
  });

  it("leaves no edge cache headers on the tagged page", () => {
    const stored = new Response("page", {
      headers: { "Cloudflare-CDN-Cache-Control": "max-age=60", "Cache-Tag": "pricing" },
    });
    const { headers } = integrationVia.remember(page("/?via=zapier"), stored);
    expect(headers.get("Cloudflare-CDN-Cache-Control")).toBeNull();
    expect(headers.get("Cache-Tag")).toBeNull();
  });

  it("is not set for an unknown source", () => {
    expect(
      integrationVia.remember(page("/?via=nobody"), ok()).headers.get("Set-Cookie"),
    ).toBeNull();
  });

  it("keeps the first source", () => {
    const request = page("/?via=zapier", `${VIA_COOKIE}=woocommerce`);
    expect(integrationVia.remember(request, ok()).headers.get("Set-Cookie")).toBeNull();
    expect(viaOf(request)).toBe("woocommerce");
  });
});

const email = "jane@example.com";

/** What the signup hook writes for a user Better Auth is about to create. */
async function sourceWritten(db = createInMemoryDb().db, cookie?: string) {
  const made = await userHooks(db).create.before({ email }, { request: page("/", cookie) });
  return made?.data.signupSource;
}

describe("a signup", () => {
  it("is tagged from the cookie", async () => {
    expect(await sourceWritten(undefined, `${VIA_COOKIE}=chrome-extension`)).toBe(
      "chrome-extension",
    );
  });

  it("with a held Stripe App install and no source came from Stripe's marketplace", async () => {
    expect(await sourceWritten(undefined, "__Host-fh_held_install=secret")).toBe(
      "stripe-marketplace",
    );
  });

  it("with neither has no source", async () => {
    expect(await sourceWritten()).toBeNull();
  });

  /** A database, and what /signup holds in it for a browser that followed ?via=zapier. */
  async function askedForALink(address: string, now?: number) {
    const { db, sqlite } = createInMemoryDb();
    const env = { DB: d1Over(sqlite) } as unknown as Env;
    await holdSignupSource(env, page("/signup", `${VIA_COOKIE}=zapier`), address, now);
    return db;
  }

  it("opened from the email on another device keeps the source of the browser that asked", async () => {
    expect(await sourceWritten(await askedForALink("Jane@Example.com"))).toBe("zapier");
  });

  it("does not take a source held more than a day ago", async () => {
    const yesterday = Date.now() - 25 * 60 * 60 * 1000;
    expect(await sourceWritten(await askedForALink(email, yesterday))).toBeNull();
  });

  it("keeps the latest browser to ask, and the hold goes once read", async () => {
    const { db, sqlite } = createInMemoryDb();
    const env = { DB: d1Over(sqlite) } as unknown as Env;
    await holdSignupSource(env, page("/signup", `${VIA_COOKIE}=zapier`), email);
    await holdSignupSource(env, page("/signup", `${VIA_COOKIE}=slack`), email);
    expect(await sourceWritten(db)).toBe("slack");
    expect(await db.select().from(signupSourceHolds)).toEqual([]);
  });

  it("goes ahead when the hold table cannot be read or written", async () => {
    const { db, sqlite } = createInMemoryDb();
    sqlite.exec("DROP TABLE signup_source_holds");
    const env = { DB: d1Over(sqlite) } as unknown as Env;
    await holdSignupSource(env, page("/signup", `${VIA_COOKIE}=zapier`), email);
    expect(await sourceWritten(db)).toBeNull();
  });

  it("is swept nightly and kept out of the backups", () => {
    const source = (path: string) =>
      readFileSync(new URL(`../app/lib/${path}`, import.meta.url), "utf8");
    expect(source("cron/registry.ts")).toContain("handler: retentionSignupSourceHolds");
    expect(source("backup/d1-backup.ts")).toContain('"signup_source_holds",');
  });

  it("sweeps holds older than a day and no others", async () => {
    const { db, sqlite } = createInMemoryDb();
    const env = { DB: d1Over(sqlite) } as unknown as Env;
    const asked = page("/signup", `${VIA_COOKIE}=zapier`);
    await holdSignupSource(env, asked, "old@example.com", Date.now() - 25 * 60 * 60 * 1000);
    await holdSignupSource(env, asked, email);
    expect(await deleteStaleSignupSourceHolds(db)).toBe(1);
    expect(await db.select().from(signupSourceHolds)).toHaveLength(1);
  });

  it("is counted as having connected and recovered after disconnecting", async () => {
    const { db, sqlite } = createInMemoryDb();
    await db.insert(user).values({ id: "u1", name: "Jane", email, signupSource: "slack" });
    addAccount(sqlite, { id: "acc_1" });
    await db
      .insert(accountMembers)
      .values({ id: "m_1", accountId: "acc_1", userId: "u1", role: "owner", status: "active" });
    addConnection(sqlite, { id: "sc_1", accountId: "acc_1" });
    await db.update(stripeConnections).set({ livemode: true, disconnectedAt: new Date() });
    const counted = [{ source: "Slack", signedUp: 1, connected: 1, recovering: 1 }];
    await db.update(accounts).set({ recoveryStartedAt: new Date() });
    expect(await countSignupSources(db)).toEqual(counted);
    // On since before the start time was kept.
    await db.update(accounts).set({ recoveryStartedAt: null, liveSendsEnabled: true });
    expect(await countSignupSources(db)).toEqual(counted);
  });

  it("is counted by source with how far it got", async () => {
    const { db, sqlite } = createInMemoryDb();
    await db.insert(user).values({ id: "u1", name: "Jane", email, signupSource: "woocommerce" });
    addAccount(sqlite, { id: "acc_1" });
    await db
      .insert(accountMembers)
      .values({ id: "m_1", accountId: "acc_1", userId: "u1", role: "owner", status: "active" });
    expect(await countSignupSources(db)).toEqual([
      { source: "WooCommerce plugin", signedUp: 1, connected: 0, recovering: 0 },
    ]);
  });
});

describe("a link from the extension", () => {
  it("says Chrome or Edge, in words the site counts", () => {
    for (const [agent, source] of [
      ["Mozilla/5.0 Chrome/140.0 Safari/537.36", "chrome-extension"],
      ["Mozilla/5.0 Chrome/140.0 Safari/537.36 Edg/140.0", "edge-extension"],
    ]) {
      vi.stubGlobal("navigator", { userAgent: agent });
      const link = siteLink("/product/disputes");
      expect(integrationVia.remember(new Request(link), ok()).headers.get("Set-Cookie")).toContain(
        source,
      );
    }
    vi.unstubAllGlobals();
  });
});

describe("the MCP registry entry", () => {
  it("states the server's own version", () => {
    expect(registryEntry.version).toBe(MCP_SERVER_INFO.version);
  });
});

describe("an app connecting over MCP", () => {
  it("is Claude or Grok only when its own host says so", () => {
    expect(sourceOfMcpClient("https://claude.ai/api/mcp/auth_callback")).toBe("claude");
    expect(sourceOfMcpClient("https://claude.com/api/mcp/auth_callback")).toBe("claude");
    expect(sourceOfMcpClient("https://grok.com/connectors-oauth-exchange-code/")).toBe("grok");
    expect(sourceOfMcpClient("https://claude.ai.example.com/callback")).toBe("mcp");
    expect(sourceOfMcpClient("https://grok.com.example.com/callback")).toBe("mcp");
    expect(sourceOfMcpClient("http://localhost:8787/callback")).toBe("mcp");
  });
});
