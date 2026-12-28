import { describe, expect, it } from "vitest";

import { countSignupSources } from "~/lib/admin/users.server";
import { userHooks } from "~/lib/auth/auth.server";
import { holdSignupSource } from "~/lib/signup-source.server";
import { rememberVia, VIA_COOKIE, viaOf } from "~/lib/signup-source";
import { accountMembers, user } from "~/db";

import { createInMemoryDb, d1Over } from "./helpers/inmemory-db";
import { addAccount } from "./helpers/seed";

const page = (path: string, cookie?: string) =>
  new Request(`https://foxhoundapp.com${path}`, cookie ? { headers: { cookie } } : undefined);
const ok = () => new Response("page", { headers: { "Cache-Control": "public, max-age=0" } });

describe("the ?via= cookie", () => {
  it("is set for a known source, and the page is then nobody else's", () => {
    const tagged = rememberVia(page("/pricing?via=woocommerce"), ok());
    expect(tagged.headers.get("Set-Cookie")).toContain(`${VIA_COOKIE}=woocommerce`);
    expect(tagged.headers.get("Cache-Control")).toContain("no-store");
  });

  it("is not set for an unknown source", () => {
    expect(rememberVia(page("/?via=nobody"), ok()).headers.get("Set-Cookie")).toBeNull();
  });

  it("keeps the first source", () => {
    const request = page("/?via=zapier", `${VIA_COOKIE}=woocommerce`);
    expect(rememberVia(request, ok()).headers.get("Set-Cookie")).toBeNull();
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
