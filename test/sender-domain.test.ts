import type Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { createPublicKey, createPrivateKey } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SES_CONFIGURATION_SET, SES_EVENTS_HEADER, SES_REGION } from "~/lib/email/constants";
import { parseSenderAddress, SENDER_DOMAIN_UNAVAILABLE } from "~/lib/settings/sender-domain";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { merchantContext } from "./helpers/merchant-context";

// A merchant's own sending address: who may claim a domain, what SES is asked, and what happens when it stops
// verifying. SES is a fake that keeps identities.

const harness = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

const {
  addSenderDomain,
  checkSenderDomain,
  checkSenderDomains,
  readSenderDomain,
  removeSenderDomain,
} = await import("~/lib/settings/sender-domain.server");
const emailRoute = await import("~/routes/app/settings/email");

const NOW = new Date("2026-12-22T12:00:00Z");
const DAY = 86_400_000;
const later = (days: number) => new Date(NOW.getTime() + days * DAY);

interface Identity {
  selector: string;
  privateKey: string;
  status: string;
}

let sqlite: Database.Database;
let identities: Map<string, Identity>;
let sesDown: boolean;
let mail: EmailSendMessage[];

const env = {
  BETTER_AUTH_URL: "https://foxhoundapp.test",
  SES_ACCESS_KEY_ID: "AKIDEXAMPLE",
  SES_SECRET_ACCESS_KEY: "secret-example",
  SES_EVENTS_SECRET: "s".repeat(64),
  EMAIL: {
    send: async (m: EmailSendMessage) => {
      mail.push(m);
      return { messageId: "cf_1" };
    },
  },
} as unknown as Env;
const unset = { ...env, SES_ACCESS_KEY_ID: undefined } as unknown as Env;

const refusal = (status: number, type: string) =>
  new Response("{}", { status, headers: { "x-amzn-errortype": type } });

async function fakeSes(request: Request): Promise<Response> {
  if (sesDown) return refusal(500, "InternalFailure");
  const domain = decodeURIComponent(new URL(request.url).pathname.split("/")[4] ?? "");
  if (request.method === "POST") {
    const body = JSON.parse(await request.text());
    if (identities.has(body.EmailIdentity)) return refusal(400, "AlreadyExistsException");
    expect(body.ConfigurationSetName).toBe(SES_CONFIGURATION_SET);
    identities.set(body.EmailIdentity, {
      selector: body.DkimSigningAttributes.DomainSigningSelector,
      privateKey: body.DkimSigningAttributes.DomainSigningPrivateKey,
      status: "PENDING",
    });
    return Response.json({});
  }
  const found = identities.get(domain);
  if (!found) return refusal(404, "NotFoundException");
  if (request.method === "DELETE") {
    identities.delete(domain);
    return new Response(null, { status: 200 });
  }
  return Response.json({
    VerifiedForSendingStatus: found.status === "SUCCESS",
    DkimAttributes: { Status: found.status },
  });
}

beforeEach(() => {
  const made = createInMemoryDb();
  sqlite = made.sqlite;
  harness.db = made.db;
  identities = new Map();
  sesDown = false;
  mail = [];
  vi.stubGlobal("fetch", fakeSes);
  for (const id of ["a", "b"]) {
    sqlite
      .prepare(
        "INSERT INTO accounts (id, name, created_at, notification_email, live_sends_enabled) VALUES (?, ?, 1, ?, 1)",
      )
      .run(id, id, `owner@${id}.test`);
    sqlite
      .prepare(
        "INSERT INTO stripe_connections (id, account_id, stripe_user_id, is_primary, connected_at, created_at) VALUES (?, ?, ?, 1, 1, 1)",
      )
      .run(`c_${id}`, id, `acct_${id}`);
  }
});

const add = (account: string, address = "billing@acme.test", now = NOW) =>
  addSenderDomain(env, account, address, now);
const view = (account: string) => readSenderDomain(harness.db as never, account);
const publish = (domain = "acme.test", status = "SUCCESS") => {
  identities.get(domain)!.status = status;
};

describe("adding an address", () => {
  it("shows the one DNS record, whose key is the pair of the one SES signs with", async () => {
    expect(await add("a", " Billing@Acme.test ")).toEqual({ ok: true, status: "pending" });
    const shown = (await view("a"))!;
    const made = identities.get("acme.test")!;
    expect(shown).toMatchObject({ address: "billing@acme.test", status: "pending" });
    expect(shown.recordName).toBe(`${made.selector}._domainkey.acme.test`);
    const pair = createPublicKey(
      createPrivateKey({
        key: Buffer.from(made.privateKey, "base64"),
        format: "der",
        type: "pkcs8",
      }),
    );
    expect(shown.recordValue).toBe(
      `p=${pair.export({ format: "der", type: "spki" }).toString("base64")}`,
    );
    // The private key is SES's alone.
    const row = JSON.stringify(sqlite.prepare("SELECT * FROM stripe_connections").all());
    expect(row).not.toContain(made.privateKey.slice(0, 60));
  });

  it("refuses Foxhound's own domains, mailbox providers and anything that is not an address", () => {
    for (const bad of [
      "x@foxhoundapp.com",
      "x@Send.FoxhoundApp.com",
      "x@gmail.com",
      "acme.test",
      "a@b",
      "a@acme.test\r\nBcc: x@y.test",
      null,
    ])
      expect(parseSenderAddress(bad)).toMatchObject({ ok: false });
    expect(parseSenderAddress("x@notfoxhoundapp.com")).toMatchObject({ ok: true });
  });

  it("releases the claim when SES cannot make the identity", async () => {
    sesDown = true;
    expect(await add("a")).toMatchObject({ ok: false });
    expect(await view("a")).toBeNull();
    sesDown = false;
    expect(await add("b")).toMatchObject({ ok: true });
  });
});

describe("one merchant per domain", () => {
  it("refuses a domain another merchant holds, and leaves theirs alone", async () => {
    await add("a");
    const before = await view("a");
    expect(await add("b", "other@acme.test")).toMatchObject({ ok: false });
    publish();
    await checkSenderDomain(env, "a", NOW);
    expect(await add("b", "other@acme.test", later(60))).toMatchObject({ ok: false });
    expect(await view("a")).toEqual({ ...before, status: "verified" });
    expect(await view("b")).toBeNull();
  });

  it("the database refuses a second claim even when both passed the check", async () => {
    await add("a");
    expect(() =>
      sqlite.exec(
        "UPDATE stripe_connections SET sender_domain = 'acme.test', sender_dkim_selector = 'fh2' WHERE id = 'c_b'",
      ),
    ).toThrow(/UNIQUE/);
  });

  it("lets a claim nobody verified in a week go to another merchant, with a new key", async () => {
    await add("a");
    const old = identities.get("acme.test")!.selector;
    expect(await add("b", "billing@acme.test", later(6))).toMatchObject({ ok: false });
    expect(await add("b", "billing@acme.test", later(8))).toMatchObject({ ok: true });
    expect(await view("a")).toBeNull();
    expect(identities.get("acme.test")!.selector).not.toBe(old);
  });

  it("never verifies a new claim on the records a former holder left", async () => {
    await add("a");
    publish();
    await checkSenderDomain(env, "a", NOW);
    const old = (await view("a"))!;
    // The merchant disconnects Stripe; the identity and the DNS record stay behind.
    sqlite.exec("UPDATE stripe_connections SET disconnected_at = 5 WHERE id = 'c_a'");
    expect(await add("b")).toMatchObject({ ok: true });
    expect(await checkSenderDomain(env, "b", NOW)).toEqual({ ok: true, status: "pending" });
    expect((await view("b"))!.recordName).not.toBe(old.recordName);
  });
});

describe("checking and removing", () => {
  it("moves a lost domain off its address, tells the merchant once, and takes it back when the record returns", async () => {
    await add("a");
    expect(await checkSenderDomains(env, NOW)).toEqual({ checked: 1, changed: 0, failed: [] });
    publish();
    expect(await checkSenderDomains(env, later(1))).toMatchObject({ changed: 1 });
    publish("acme.test", "TEMPORARY_FAILURE");
    expect(await checkSenderDomains(env, later(2))).toMatchObject({ changed: 0 });
    expect((await view("a"))!.status).toBe("verified");

    publish("acme.test", "FAILED");
    await checkSenderDomains(env, later(3));
    await checkSenderDomains(env, later(4));
    expect((await view("a"))!.status).toBe("lost");
    expect(mail.map((m) => m.to)).toEqual(["owner@a.test"]);
    expect(mail[0].text).toContain("billing@acme.test");

    publish();
    await checkSenderDomains(env, later(5));
    expect((await view("a"))!.status).toBe("verified");
  });

  it("an SES outage changes nothing and is reported", async () => {
    await add("a");
    publish();
    await checkSenderDomain(env, "a", NOW);
    sesDown = true;
    expect((await checkSenderDomains(env, NOW)).failed).toHaveLength(1);
    expect(await checkSenderDomain(env, "a", NOW)).toMatchObject({ ok: false });
    expect((await view("a"))!.status).toBe("verified");
    sesDown = false;
    identities.clear();
    await checkSenderDomain(env, "a", NOW);
    expect((await view("a"))!.status).toBe("lost");
  });

  it("removes the claim and SES's identity, and the claim even when SES is down", async () => {
    await add("a");
    await removeSenderDomain(env, "a");
    expect(identities.size).toBe(0);
    await add("a");
    sesDown = true;
    expect(await removeSenderDomain(env, "a")).toEqual({ ok: true, status: null });
    expect(await view("a")).toBeNull();
  });
});

describe("/settings/email", () => {
  async function render(e: Env) {
    const context = merchantContext({ accountId: "a", env: e });
    const request = new Request("https://foxhoundapp.test/settings/email");
    const loaderData = await emailRoute.loader({ context, request, params: {} } as never);
    const Page = emailRoute.default as never;
    const Stub = createRoutesStub([
      { path: "/settings/email", Component: () => createElement(Page, { loaderData } as never) },
    ]);
    return renderToStaticMarkup(createElement(Stub, { initialEntries: ["/settings/email"] }));
  }
  async function post(e: Env, fields: Record<string, string>) {
    const body = new FormData();
    for (const [k, v] of Object.entries(fields)) body.append(k, v);
    const request = new Request("https://foxhoundapp.test/settings/email", {
      method: "POST",
      body,
    });
    const context = merchantContext({ accountId: "a", env: e });
    const res = await emailRoute.action({ context, request, params: {} } as never);
    return (res as unknown as { data: Record<string, unknown> }).data;
  }

  it("says the feature is not available while the secrets are unset, and refuses the post", async () => {
    expect(await render(unset)).toContain(SENDER_DOMAIN_UNAVAILABLE);
    expect(
      await post(unset, { _action: "domain-add", senderAddress: "billing@acme.test" }),
    ).toMatchObject({ ok: false, error: SENDER_DOMAIN_UNAVAILABLE });
    expect(await view("a")).toBeNull();
  });

  it("adds, shows the record, checks and removes", async () => {
    expect(await render(env)).not.toContain(SENDER_DOMAIN_UNAVAILABLE);
    await post(env, { _action: "domain-add", senderAddress: "billing@acme.test" });
    const shown = (await view("a"))!;
    const html = await render(env);
    expect(html).toContain(shown.recordName);
    expect(html).toContain("Waiting for DNS");
    publish();
    await post(env, { _action: "domain-check" });
    expect(await render(env)).toContain("Verified");
    await post(env, { _action: "domain-remove" });
    expect(await view("a")).toBeNull();
  });
});

it("the AWS stack names the region, configuration set and header the Worker uses", () => {
  const text = readFileSync("aws/ses-sending.json", "utf8");
  const { Resources: r } = JSON.parse(text);
  expect(r.ConfigurationSet.Properties.Name).toBe(SES_CONFIGURATION_SET);
  expect(r.WebhookConnection.Properties.AuthParameters.ApiKeyAuthParameters.ApiKeyName).toBe(
    SES_EVENTS_HEADER,
  );
  expect(text).toContain(`{ "Ref": "AWS::Region" }, "${SES_REGION}"`);
});
