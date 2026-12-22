import { readFileSync } from "node:fs";

import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

import { accounts, emailOptOuts } from "~/db/schema";
import * as schema from "~/db/schema";
import { buildSuppressionInsert } from "~/lib/email/events";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { makeRateLimiterNamespace } from "./helpers/rate-limiter";

// The /u/:token unsubscribe page: signed token, idempotent opt-out per merchant, per-IP limit.

const harness = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

const route = await import("~/routes/utility/unsubscribe");
const { signUnsubscribeToken } = await import("~/lib/email/unsubscribe-token");
const { SendGates } = await import("~/lib/email/dispatch");
const isSuppressed = async (env: Env, to: string, accountId: string | null) =>
  (await SendGates.read(env, [{ to, accountId }])).suppressed({ to, accountId });

const ACCOUNT = "acct_sample";
const EMAIL = "sam@example.com";

const fakeRateLimiter = () => makeRateLimiterNamespace();

function makeEnv(rateLimiter = fakeRateLimiter()) {
  return { ENCRYPTION_KEY: "a".repeat(64), RATE_LIMITER: rateLimiter } as unknown as Env;
}

const context = (env: Env): unknown => ({
  get: () => ({ env, ctx: {} as ExecutionContext }),
});

async function seed() {
  const { db } = createInMemoryDb();
  harness.db = db;
  await db.insert(accounts).values({ id: ACCOUNT, name: "Sample" });
  return db;
}

type LoaderData = Awaited<ReturnType<typeof route.loader>>;

const callLoader = async (env: Env, token: string | undefined): Promise<LoaderData> =>
  route.loader({
    params: { token },
    request: new Request(`https://foxhoundapp.test/u/${token ?? ""}`),
    context: context(env),
  } as never);

/** The page's confirm button, the one visit that writes. */
const confirm = async (env: Env, token: string | undefined) =>
  route.action({
    params: { token },
    request: new Request(`https://foxhoundapp.test/u/${token ?? ""}`, {
      method: "POST",
      body: new URLSearchParams({ confirm: "1" }),
    }),
    context: context(env),
  } as never);

const optOuts = async (db: Awaited<ReturnType<typeof seed>>) =>
  db.select().from(emailOptOuts).where(eq(emailOptOuts.email, EMAIL));

describe("the /u/:token page", () => {
  it("opts the address out of the merchant who wrote, once, and out of no other merchant's email", async () => {
    const db = await seed();
    const env = makeEnv();
    await db.insert(accounts).values({ id: "acct_other", name: "Other" });
    const token = await signUnsubscribeToken(env, { email: "Sam@Example.com", accountId: ACCOUNT });

    expect(await confirm(env, token)).toEqual({ state: "done", sender: "Sample" });
    expect(await confirm(env, token)).toMatchObject({ state: "already", sender: "Sample" });
    expect(await optOuts(db)).toHaveLength(1);
    expect(await isSuppressed(env, EMAIL, ACCOUNT)).toBe(true);
    expect(await isSuppressed(env, "SAM@example.com", ACCOUNT)).toBe(true);
    expect(await isSuppressed(env, EMAIL, "acct_other")).toBe(false);
  });

  it("still binds the merchant who links the same Stripe account under a new Foxhound account", async () => {
    const db = await seed();
    const env = makeEnv();
    await db.insert(accounts).values([
      { id: "acct_again", name: "Sample again" },
      { id: "acct_other", name: "Other" },
    ]);
    const connection = (
      id: string,
      accountId: string,
      stripeUserId: string,
      disconnectedAt?: Date,
    ) => ({ id, accountId, stripeUserId, disconnectedAt, createdAt: now }) as const;
    await db
      .insert(schema.stripeConnections)
      .values([
        connection("c1", ACCOUNT, "acct_stripe", now),
        connection("c2", "acct_again", "acct_stripe"),
        connection("c3", "acct_other", "acct_stripe_other"),
      ]);
    await confirm(env, await signUnsubscribeToken(env, { email: EMAIL, accountId: ACCOUNT }));
    expect(await isSuppressed(env, EMAIL, "acct_again")).toBe(true);
    expect(await isSuppressed(env, EMAIL, "acct_other")).toBe(false);
  });

  it("opening the link writes nothing: a scanner's GET only gets the confirm button", async () => {
    const db = await seed();
    const env = makeEnv();
    const token = await signUnsubscribeToken(env, { email: EMAIL, accountId: ACCOUNT });
    expect(await callLoader(env, token)).toEqual({ state: "confirm", sender: "Sample" });
    expect(await optOuts(db)).toHaveLength(0);
    expect(await isSuppressed(env, EMAIL, ACCOUNT)).toBe(false);
  });

  it("a tampered or unknown token is the invalid state and writes nothing", async () => {
    const db = await seed();
    const env = makeEnv();
    expect(await callLoader(env, "not-a-token")).toEqual({ state: "invalid" });
    expect(await callLoader(env, " ")).toEqual({ state: "invalid" });
    expect(await confirm(env, "not-a-token")).toEqual({ state: "invalid" });
    expect(await optOuts(db)).toHaveLength(0);
  });
});

describe("the page is rate limited per IP", () => {
  const middleware = () => {
    const fns = (route as { middleware?: unknown[] }).middleware;
    expect(Array.isArray(fns), "the route exports a middleware list").toBe(true);
    return (fns as Array<(args: unknown, next: () => Promise<unknown>) => Promise<unknown>>)[0];
  };

  const hit = (env: Env, method = "GET", ip = "203.0.113.7") => {
    const next = vi.fn(async () => new Response("page"));
    const result = middleware()(
      {
        request: new Request("https://foxhoundapp.test/u/tok", {
          method,
          headers: { "cf-connecting-ip": ip },
        }),
        params: { token: "tok" },
        context: context(env),
      },
      next,
    );
    return { result, next };
  };

  it("lets ten GETs through and answers the eleventh 429 'Too many requests' as plain text", async () => {
    const env = makeEnv();
    for (let i = 0; i < 10; i++) {
      const { result, next } = hit(env);
      await result;
      expect(next).toHaveBeenCalledTimes(1);
    }
    const { result, next } = hit(env);
    const res = (await result) as Response;
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toBe(429);
    expect(res.headers.get("Content-Type")).toMatch(/^text\/plain/);
    expect(res.headers.get("Cache-Control")).toMatch(/no-store/);
    expect(await res.text()).toBe("Too many requests");
  });

  it("does not spend the budget on the RFC 8058 one-click POST", async () => {
    const limiter = fakeRateLimiter();
    const env = makeEnv(limiter);
    for (let i = 0; i < 12; i++) {
      const { result, next } = hit(env, "POST");
      await result;
      expect(next).toHaveBeenCalledTimes(1);
    }
    expect(limiter.names).toEqual([]);
  });
});

const now = new Date("2026-07-21T00:00:00.000Z");

describe("email_suppressions rows", () => {
  const row = (
    email: string,
    reason: string | null,
    accountId: string | null,
    at: Date | null,
  ) => ({
    email,
    token: "t",
    reason,
    accountId,
    suppressedAt: at,
  });

  it("a bounce stops every account; an old opt-out stops only the account it names", async () => {
    const db = await seed();
    const env = makeEnv();
    await db.insert(accounts).values({ id: "acct_other", name: "Other" });
    await db
      .insert(schema.emailSuppressions)
      .values([
        row("bounced@example.com", "hard_bounce", ACCOUNT, now),
        row("Legacy@Example.com", "unsubscribe", ACCOUNT, now),
        row("unknown@example.com", "unsubscribe", null, now),
        row("migrated@example.com", null, ACCOUNT, null),
      ]);
    const stopped = async (email: string) => [
      await isSuppressed(env, email, ACCOUNT),
      await isSuppressed(env, email, "acct_other"),
      await isSuppressed(env, email, null),
    ];
    expect(await stopped("bounced@example.com")).toEqual([true, true, true]);
    expect(await stopped("legacy@example.com")).toEqual([true, false, false]);
    expect(await stopped("unknown@example.com")).toEqual([true, true, true]);
    expect(await stopped("migrated@example.com")).toEqual([false, false, false]);
  });

  it.each([
    ["one account's old opt-out", "unsubscribe", now],
    ["a migrated row that suppressed nothing", null, null],
  ])("a later bounce takes over %s and stops every account", async (_label, reason, at) => {
    const db = await seed();
    const env = makeEnv();
    await db.insert(accounts).values({ id: "acct_other", name: "Other" });
    await db.insert(schema.emailSuppressions).values(row(EMAIL, reason, ACCOUNT, at));
    await buildSuppressionInsert(db, {
      email: "Sam@Example.com",
      token: "evt",
      reason: "hard_bounce",
      accountId: ACCOUNT,
      now,
    });
    expect(await isSuppressed(env, EMAIL, "acct_other")).toBe(true);
  });

  it("the migration gives each account's opt-outs to that account and leaves the rows in place", () => {
    const { sqlite } = createInMemoryDb();
    sqlite.exec("INSERT INTO accounts (id, name) VALUES ('a', 'A')");
    const insert = sqlite.prepare(
      "INSERT INTO email_suppressions (id, email, token, reason, account_id, suppressed_at) VALUES (?, ?, 't', ?, ?, ?)",
    );
    insert.run("s1", "One@example.com", "unsubscribe", "a", 5);
    insert.run("s2", "two@example.com", "hard_bounce", "a", 5);
    insert.run("s3", "three@example.com", "unsubscribe", null, 5);
    insert.run("s4", "four@example.com", "unsubscribe", "a", null);
    const file = readFileSync("drizzle/migrations/0114_payer_controls.sql", "utf8");
    const copy = file.split("--> statement-breakpoint").at(-1) as string;
    sqlite.exec(copy);
    expect(
      sqlite.prepare("SELECT account_id, email, opted_out_at FROM email_opt_outs").all(),
    ).toEqual([{ account_id: "a", email: "one@example.com", opted_out_at: 5 }]);
    expect(sqlite.prepare("SELECT count(*) AS n FROM email_suppressions").get()).toEqual({ n: 4 });
  });
});

describe("the link signing key (EMAIL_TOKEN_KEY, falling back to ENCRYPTION_KEY)", () => {
  it("signs with EMAIL_TOKEN_KEY once set, and a link signed before it still verifies", async () => {
    const { signUnsubscribeToken, verifyUnsubscribeToken } =
      await import("~/lib/email/unsubscribe-token");
    const payload = { email: "cust@example.com", accountId: "acc_1" };
    const before = { ENCRYPTION_KEY: "a".repeat(64) } as unknown as Env;
    const after = {
      ENCRYPTION_KEY: "a".repeat(64),
      EMAIL_TOKEN_KEY: "b".repeat(64),
    } as unknown as Env;
    const emailKeyOnly = {
      ENCRYPTION_KEY: "c".repeat(64),
      EMAIL_TOKEN_KEY: "b".repeat(64),
    } as unknown as Env;

    const old = await signUnsubscribeToken(before, payload);
    expect(await verifyUnsubscribeToken(after, old)).toMatchObject(payload);

    const fresh = await signUnsubscribeToken(after, payload);
    expect(fresh).not.toBe(old);
    // Signed with EMAIL_TOKEN_KEY, not ENCRYPTION_KEY: it verifies where only that key matches.
    expect(await verifyUnsubscribeToken(emailKeyOnly, fresh)).toMatchObject(payload);
    expect(await verifyUnsubscribeToken(before, fresh)).toBeNull();
  });
});
