import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cloudflareContext } from "@dustinedwards/site-runtime/context";

import { createInMemoryDb, d1Over } from "./helpers/inmemory-db";
import { makeRateLimiterNamespace } from "./helpers/rate-limiter";

// The sign-in mail's send, its named refusals, the link-confirm POST and the typed code.

interface SentMessage {
  from: { email: string; name: string };
  to: string;
  subject: string;
  html: string;
  text?: string;
  headers?: Record<string, string>;
  [key: string]: unknown;
}

const harness = vi.hoisted(() => ({ db: null as unknown, renderThrows: false }));

// Lets one test make the render throw.
vi.mock("~/lib/email/templates", async (importOriginal) => {
  const real = await importOriginal<typeof import("~/lib/email/templates")>();
  return {
    ...real,
    renderFoxhoundSignInLinkEmail: (
      input: Parameters<typeof real.renderFoxhoundSignInLinkEmail>[0],
    ) => {
      if (harness.renderThrows) throw new Error(`render broke on ${input.url}`);
      return real.renderFoxhoundSignInLinkEmail(input);
    },
  };
});

// auth.server.ts builds its Drizzle adapter from getDb(env); hand it the real
// schema in memory instead of a D1 binding.
vi.mock("~/db/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db/client")>()),
  getDb: () => harness.db,
}));

const { requestSignInLink, signInWithCode } =
  await import("@dustinedwards/site-runtime/sign-in-form");
const { getBetterAuth } = await import("~/lib/auth");
const { passkeyOfferURL } = await import("~/lib/auth/sign-in-link.server");
const { sendSignInLinkEmail } = await import("~/lib/auth/send-auth-email");

const BASE = "https://foxhoundapp.com";
const TO = "jane@example.com";
const TOKEN = "EXAMPLE-NOT-A-TOKEN";
const URL_FIXTURE = `${BASE}/api/auth/magic-link/verify?token=${TOKEN}&callbackURL=%2Fconsole`;
const CODE = "000000";

let sqlite: Database.Database;
let sent: SentMessage[];
let asked = "";

function makeEnv(
  email: unknown = { send: async (m: SentMessage) => (sent.push(m), { id: "msg_1" }) },
): Env {
  return {
    BETTER_AUTH_URL: BASE,
    BETTER_AUTH_SECRET: "test-secret-not-real-0123456789abcdef",
    // site-runtime's sign-in fails closed without both Turnstile keys, as production has them. Cloudflare's
    // always-pass test keys; siteverify itself is stubbed below, and names this site's host as Turnstile does.
    TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
    TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
    // The per-address code limiter refuses without its Durable Object (site-runtime fails it closed).
    AUTH_RATE_LIMITER: makeRateLimiterNamespace(),
    DB: d1Over(sqlite),
    EMAIL: email,
  } as unknown as Env;
}

/** Every string any console method was called with, errors included. */
function consoleSpies() {
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  );
  return () =>
    spies
      .flatMap((s) => s.mock.calls.flat())
      .map((a) => (a instanceof Error ? `${a.name} ${a.message} ${a.stack ?? ""}` : String(a)))
      .join("\n");
}

beforeEach(() => {
  let db: ReturnType<typeof createInMemoryDb>["db"];
  ({ sqlite, db } = createInMemoryDb());
  harness.db = db;
  harness.renderThrows = false;
  sent = [];
  asked = "";
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    String(input instanceof Request ? input.url : input).startsWith(
      "https://challenges.cloudflare.com/",
    )
      ? Promise.resolve(Response.json({ success: true, hostname: new URL(BASE).hostname }))
      : realFetch(input, init),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** What /login sends: the page's own path to Better Auth's handler. */
async function ask(env: Env, email = TO) {
  const answer = await requestSignInLink(
    await getBetterAuth(env),
    new Request(`${BASE}/login`, { method: "POST", headers: { origin: BASE } }),
    {
      email,
      captchaToken: "XXXX.DUMMY.TOKEN.XXXX",
      callbackURL: passkeyOfferURL(env, "/console"),
      newUserCallbackURL: passkeyOfferURL(env, "/console"),
      errorCallbackURL: new URL("/sign-in/confirm", env.BETTER_AUTH_URL).toString(),
    },
  );
  // The browser keeps the cookie that says it asked, and sends it with the code.
  if (answer.status === "sent") {
    asked = answer.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
  }
  return answer.status;
}

/** The six-digit code the mail's text part carries on its own line. */
function codeIn(m: SentMessage): string {
  const found = /\n {4}(\d{6})\n/.exec(m.text ?? "");
  if (!found) throw new Error("no code in the mail");
  return found[1];
}

/** A typed code from `ip` (Better Auth limits a code to three tries a minute
 *  from one address, beside the code's own three). */
async function typeCode(env: Env, code: string, ip = "203.0.113.1") {
  const headers = { origin: BASE, "cf-connecting-ip": ip, cookie: asked };
  return signInWithCode(
    await getBetterAuth(env),
    new Request(`${BASE}/login?code`, { method: "POST", headers }),
    {
      email: TO,
      code,
    },
  );
}

function linkTokens(): string[] {
  return (
    sqlite
      .prepare("SELECT identifier FROM verification WHERE identifier LIKE 'magic-link:%'")
      .all() as {
      identifier: string;
    }[]
  ).map((r) => r.identifier.slice("magic-link:".length));
}

describe("the sign-in link is sent when a page asks for one", () => {
  it("one mail to the address, carrying the confirm page's link", async () => {
    expect(await ask(makeEnv())).toBe("sent");

    expect(sent).toHaveLength(1);
    const m = sent[0];
    expect(m.to).toBe(TO);
    const hrefs = [...m.html.matchAll(/<a\b[^>]*href="([^"]*)"/g)].map((x) => x[1]);
    expect(hrefs).toHaveLength(1);
    const raw = hrefs[0].replace(/&amp;/g, "&");
    const href = new URL(raw);
    // The link opens the confirm page, whose button signs in (site-runtime
    // ./sign-in). Better Auth stores the token hashed (SHA-256, base64url), and
    // the link lands on the passkey offer, which goes on to /console.
    expect(href.origin + href.pathname).toBe(`${BASE}/sign-in/confirm`);
    const token = href.searchParams.get("token") ?? "";
    expect(linkTokens()).toEqual([createHash("sha256").update(token).digest("base64url")]);
    expect(href.searchParams.get("callbackURL")).toBe(`${BASE}/passkey?next=%2Fconsole`);
    expect(href.searchParams.get("errorCallbackURL")).toBe(`${BASE}/sign-in/confirm`);
  });
});

describe("the mailed link opens /sign-in/confirm, and only its button signs in", () => {
  it("the page's POST to the mailed URL makes the session and goes on to the passkey offer; the token works once", async () => {
    const env = makeEnv();
    await ask(env);
    const link = sent[0].html.match(/<a\b[^>]*href="([^"]*)"/)![1].replace(/&amp;/g, "&");
    const { action } = await import("~/routes/auth/sign-in-confirm");
    const context = { get: (key: unknown) => (key === cloudflareContext ? { env } : undefined) };
    // Better Auth's redirect is a Response; only its 429 comes back as data.
    const press = async () =>
      (await action({
        request: new Request(link, { method: "POST" }),
        context,
      } as unknown as Parameters<typeof action>[0])) as Response;

    const first = await press();
    expect(first.status).toBe(302);
    expect(first.headers.get("location")).toBe(`${BASE}/passkey?next=%2Fconsole`);
    expect(first.headers.getSetCookie().join(";")).toContain("session_token");
    const again = await press();
    expect(again.headers.get("location")).toContain("error=");
    expect(again.headers.getSetCookie().join(";")).not.toContain("session_token=");
  });

  it("writes the source the browser followed on the user it signs up", async () => {
    const env = makeEnv();
    await ask(env);
    const link = sent[0].html.match(/<a\b[^>]*href="([^"]*)"/)![1].replace(/&amp;/g, "&");
    const { action } = await import("~/routes/auth/sign-in-confirm");
    const context = { get: (key: unknown) => (key === cloudflareContext ? { env } : undefined) };
    await action({
      request: new Request(link, {
        method: "POST",
        headers: { cookie: "__Host-fh_via=woocommerce" },
      }),
      context,
    } as unknown as Parameters<typeof action>[0]);
    expect(sqlite.prepare("SELECT signup_source AS s FROM user").get()).toEqual({
      s: "woocommerce",
    });
  });

  it("ends a read-only demo left in the browser, so it can't stand in for the account just signed in to", async () => {
    const env = makeEnv();
    await ask(env);
    const link = sent[0].html.match(/<a\b[^>]*href="([^"]*)"/)![1].replace(/&amp;/g, "&");
    const { action } = await import("~/routes/auth/sign-in-confirm");
    const context = { get: (key: unknown) => (key === cloudflareContext ? { env } : undefined) };
    const res = (await action({
      request: new Request(link, { method: "POST", headers: { cookie: "__Host-fh_demo=1" } }),
      context,
    } as unknown as Parameters<typeof action>[0])) as Response;
    const demo = res.headers.getSetCookie().find((c) => c.startsWith("__Host-fh_demo="));
    expect(demo).toMatch(/^__Host-fh_demo=;.*Max-Age=0/);
    expect(demo).toMatch(/Path=\//);
  });
});

describe("a refused send comes back named, and the link is never logged", () => {
  it("no EMAIL binding: email_binding_missing", async () => {
    const logged = consoleSpies();
    const outcome = await sendSignInLinkEmail(makeEnv(null), {
      to: TO,
      url: URL_FIXTURE,
      token: TOKEN,
      code: CODE,
    });
    expect(outcome).toEqual({ status: "failed", reason: "email_binding_missing", error: null });
    expect(logged()).not.toContain("EXAMPLE-NOT-A-TOKEN");
  });

  it("the binding throws: provider_error, with the link, token and recipient scrubbed from the error", async () => {
    const logged = consoleSpies();
    const env = makeEnv({
      send: async () => {
        throw new Error(
          `rejected message to ${TO} with link ${URL_FIXTURE}, token ${TOKEN} and code ${CODE}`,
        );
      },
    });
    const outcome = await sendSignInLinkEmail(env, {
      to: TO,
      url: URL_FIXTURE,
      token: TOKEN,
      code: CODE,
    });
    expect(outcome.status).toBe("failed");
    if (outcome.status !== "failed") return;
    expect(outcome.reason).toBe("provider_error");
    expect(outcome.error).toContain("rejected message to");
    expect(outcome.error).not.toContain("EXAMPLE-NOT-A-TOKEN");
    expect(outcome.error).not.toContain(TO);
    expect(outcome.error).not.toContain(CODE);
    expect(logged()).not.toContain("EXAMPLE-NOT-A-TOKEN");
  });

  it("a link Capsomer refuses (not https): link_refused, nothing sent", async () => {
    const outcome = await sendSignInLinkEmail(makeEnv(), {
      to: TO,
      url: "http://localhost:5173/api/auth/magic-link/verify?token=EXAMPLE-NOT-A-TOKEN",
      token: TOKEN,
      code: CODE,
    });
    expect(outcome).toEqual({ status: "failed", reason: "link_refused", error: null });
    expect(sent).toHaveLength(0);
  });

  it("an https link whose render throws: render_failed, nothing sent, nothing thrown", async () => {
    harness.renderThrows = true;
    const outcome = await sendSignInLinkEmail(makeEnv(), {
      to: TO,
      url: URL_FIXTURE,
      token: TOKEN,
      code: CODE,
    });
    expect(outcome).toEqual({ status: "failed", reason: "render_failed", error: null });
    expect(sent).toHaveLength(0);
  });

  it("through the page, a refused send is surfaced by name and the link never reaches a log", async () => {
    const logged = consoleSpies();
    let token = "";
    const env = makeEnv({
      send: async (m: SentMessage) => {
        token = /token=([^&\s]+)/.exec(m.text ?? "")?.[1] ?? "";
        throw new Error(`provider echoed ${m.text}`);
      },
    });
    expect(await ask(env)).toBe("failed");

    expect(token).not.toBe("");
    const out = logged();
    expect(out).toContain("sign-in link email not sent: provider_error");
    expect(out).not.toContain(token);
  });
});

describe("the code in the same mail signs in the tab that asked", () => {
  it("the code signs in and makes the session; it works once", async () => {
    const env = makeEnv();
    expect(await ask(env)).toBe("sent");
    const code = codeIn(sent[0]);

    const result = await typeCode(env, code);
    expect(result.status).toBe("signed-in");
    if (result.status !== "signed-in") return;
    expect(result.headers.get("Set-Cookie")).toContain("better-auth.session_token=");
    expect(sqlite.prepare("SELECT count(*) AS n FROM session").get()).toEqual({ n: 1 });

    expect((await typeCode(env, code)).status).not.toBe("signed-in");
  });

  it("a wrong code counts; after three the address takes no more codes, and the link still works", async () => {
    const env = makeEnv();
    await ask(env);
    const code = codeIn(sent[0]);
    const wrong = code === "111111" ? "222222" : "111111";

    // From three IP addresses, so the per-IP limit is not what stops the
    // fourth: three wrong codes an hour per email address, across links
    // (site-runtime's CODE_EMAIL_RULES), so a new link brings no fresh tries.
    for (const ip of ["203.0.113.2", "203.0.113.3", "203.0.113.4"]) {
      expect((await typeCode(env, wrong, ip)).status).toBe("wrong");
    }
    expect((await typeCode(env, code, "203.0.113.5")).status).toBe("email-limited");
    expect(linkTokens()).toHaveLength(1);
  });

  it("a new mail's code replaces the last one's", async () => {
    const env = makeEnv();
    await ask(env);
    await ask(env);
    const [first, second] = sent.map(codeIn);
    if (first !== second) expect((await typeCode(env, first)).status).toBe("wrong");
    expect((await typeCode(env, second)).status).toBe("signed-in");
  });

  it("the code is never logged", async () => {
    const logged = consoleSpies();
    const env = makeEnv();
    await ask(env);
    await typeCode(env, codeIn(sent[0]));
    expect(logged()).not.toContain(codeIn(sent[0]));
  });
});

// Workers refuses a promise handed from one request to another when the first request ends before it settles, so a
// sign-in setup still being built is never shared: each caller that finds no finished one builds its own.
describe("the sign-in setup cache", () => {
  it("does not hand a build in flight to another caller, and keeps a finished one", async () => {
    const env = makeEnv();
    const first = getBetterAuth(env);
    const second = getBetterAuth(env);
    expect(first).not.toBe(second);
    await Promise.all([first, second]);
    expect(await getBetterAuth(env)).toBe(await getBetterAuth(env));
  });
});
