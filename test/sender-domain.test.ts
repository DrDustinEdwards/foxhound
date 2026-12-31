import type Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { createPublicKey, createPrivateKey } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SES_CONFIGURATION_SET, SES_EVENTS_HEADER, SES_REGION } from "~/lib/email/constants";
import { parseSenderAddress, SENDER_DOMAIN_UNAVAILABLE } from "~/lib/settings/sender-domain";

import { addAccount, addConnection } from "./helpers/seed";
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
/** The TXT records in DNS, by name. */
let dns: Map<string, string>;
let sesDown: boolean;
let mail: EmailSendMessage[];

const env = {
  BETTER_AUTH_URL: "https://foxhoundapp.test",
  SES_ACCESS_KEY_ID: "AKIDEXAMPLE",
  SES_SECRET_ACCESS_KEY: "secret-example",
  SES_EVENTS_SECRET: "s".repeat(64),
  ENCRYPTION_KEY: "ab".repeat(32),
  ENCRYPTION_KEY_ID: "k1",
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

async function fakeSes(input: Request | string): Promise<Response> {
  if (typeof input === "string") {
    const record = dns.get(new URL(input).searchParams.get("name")!);
    // A resolver answers a long TXT as quoted parts.
    const data = record?.replace(/.{1,255}/g, '"$&" ').trim();
    return Response.json(data ? { Status: 0, Answer: [{ type: 16, data }] } : { Status: 3 });
  }
  const request = input;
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
    DkimAttributes: { Status: found.status, Tokens: [found.selector] },
  });
}

beforeEach(() => {
  const made = createInMemoryDb();
  sqlite = made.sqlite;
  harness.db = made.db;
  identities = new Map();
  dns = new Map();
  sesDown = false;
  mail = [];
  vi.stubGlobal("fetch", fakeSes);
  for (const id of ["a", "b"]) {
    addAccount(sqlite, { id, notificationEmail: `owner@${id}.test`, liveSendsEnabled: true });
    addConnection(sqlite, { id: `c_${id}`, accountId: id, stripeAccessToken: null });
  }
});

const add = (account: string, address = "billing@acme.test", now = NOW) =>
  addSenderDomain(env, account, address, now);
const view = (account: string) => readSenderDomain(harness.db as never, account);
const publish = (domain = "acme.test", status = "SUCCESS") => {
  identities.get(domain)!.status = status;
};
/** The merchant puts the record they were shown in their DNS. */
const putRecord = async (account: string) => {
  const shown = (await view(account))!;
  dns.set(shown.recordName, shown.recordValue);
};
/** Added, its record found, and confirmed by SES. */
async function verify(account: string, address?: string) {
  await add(account, address);
  await putRecord(account);
  expect(await checkSenderDomain(env, account, NOW)).toEqual({ ok: true, status: "proven" });
  publish();
  expect(await checkSenderDomain(env, account, NOW)).toEqual({ ok: true, status: "verified" });
}

describe("adding an address", () => {
  it("shows the one DNS record, whose key is the pair of the one SES signs with", async () => {
    expect(await add("a", " Billing@Acme.test ")).toEqual({ ok: true, status: "pending" });
    const shown = (await view("a"))!;
    expect(identities.size).toBe(0);
    await putRecord("a");
    await checkSenderDomain(env, "a", NOW);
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
    // The private key is kept sealed, and only until SES confirms the domain.
    const kept = () =>
      sqlite
        .prepare("SELECT sender_dkim_private_key FROM stripe_connections WHERE id = 'c_a'")
        .pluck()
        .get();
    expect(kept()).toMatch(/^v1:k1:/);
    publish();
    await checkSenderDomain(env, "a", NOW);
    expect(kept()).toBeNull();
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

  it("tries again when SES could not make the identity, or lost it", async () => {
    await add("a");
    await putRecord("a");
    sesDown = true;
    expect(await checkSenderDomain(env, "a", NOW)).toMatchObject({ ok: false });
    sesDown = false;
    await checkSenderDomain(env, "a", NOW);
    expect(identities.size).toBe(1);
    identities.clear();
    expect(await checkSenderDomain(env, "a", NOW)).toEqual({ ok: true, status: "proven" });
    expect(identities.size).toBe(1);
  });
});

describe("one merchant per domain", () => {
  it("an address nobody proved keeps no one else out, however often it is added again", async () => {
    await add("a");
    await removeSenderDomain(env, "a");
    await add("a");
    expect(await add("b")).toEqual({ ok: true, status: "pending" });
    await putRecord("b");
    await checkSenderDomain(env, "b", NOW);
    publish();
    expect(await checkSenderDomain(env, "b", NOW)).toEqual({ ok: true, status: "verified" });
    // The other claim neither verifies on it nor takes it down.
    expect(await checkSenderDomain(env, "a", NOW)).toEqual({ ok: true, status: "pending" });
    await removeSenderDomain(env, "a");
    expect(identities.size).toBe(1);
  });

  it("keeps a verified domain, and says so only to someone who proved it is theirs too", async () => {
    await verify("a");
    const before = await view("a");
    const { selector } = identities.get("acme.test")!;
    expect(await add("b", "other@acme.test")).toEqual({ ok: true, status: "pending" });
    expect(await checkSenderDomain(env, "b", NOW)).toEqual({ ok: true, status: "pending" });
    await putRecord("b");
    expect(await checkSenderDomain(env, "b", NOW)).toMatchObject({
      ok: false,
      error: expect.stringContaining("another Foxhound account"),
    });
    expect((await checkSenderDomains(env, NOW)).failed).toEqual([]);
    expect(await view("a")).toEqual(before);
    expect((await view("b"))!.status).toBe("pending");
    expect(identities.get("acme.test")!.selector).toBe(selector);
  });

  it("the database refuses a second proven claim even when both passed the check", async () => {
    await verify("a");
    await add("b");
    expect(() =>
      sqlite.exec("UPDATE stripe_connections SET sender_domain_status = 'proven' WHERE id = 'c_b'"),
    ).toThrow(/UNIQUE/);
  });

  it.each([
    ["was lost", "sender_domain_status = 'lost'"],
    ["is on a disconnected Stripe account", "disconnected_at = 5"],
  ])("goes to a merchant who proves it once the former holder's %s", async (_label, change) => {
    await verify("a");
    const old = (await view("a"))!;
    sqlite.exec(`UPDATE stripe_connections SET ${change} WHERE id = 'c_a'`);
    await add("b");
    // The records the former holder left behind verify nothing here.
    expect(await checkSenderDomain(env, "b", NOW)).toEqual({ ok: true, status: "pending" });
    expect((await view("b"))!.recordName).not.toBe(old.recordName);
    await putRecord("b");
    expect(await checkSenderDomain(env, "b", NOW)).toEqual({ ok: true, status: "proven" });
    expect(await view("a")).toBeNull();
  });
});

describe("checking and removing", () => {
  it("stops looking a claim up after a month, until the merchant checks it themselves", async () => {
    await add("a");
    await putRecord("a");
    expect(await checkSenderDomains(env, later(31))).toEqual({
      checked: 0,
      changed: 0,
      failed: [],
    });
    expect(await checkSenderDomain(env, "a", later(31))).toEqual({ ok: true, status: "proven" });
  });

  it("moves a lost domain off its address, tells the merchant once, and takes it back when the record returns", async () => {
    await add("a");
    expect(await checkSenderDomains(env, NOW)).toEqual({ checked: 1, changed: 0, failed: [] });
    await putRecord("a");
    expect(await checkSenderDomains(env, NOW)).toMatchObject({ changed: 1 });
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
    await verify("a");
    sesDown = true;
    expect((await checkSenderDomains(env, NOW)).failed).toHaveLength(1);
    expect(await checkSenderDomain(env, "a", NOW)).toMatchObject({ ok: false });
    expect((await view("a"))!.status).toBe("verified");
    sesDown = false;
    identities.clear();
    await checkSenderDomain(env, "a", NOW);
    expect((await view("a"))!.status).toBe("lost");
  });

  it("sends the lost-domain email again when the provider refused it, and not once it is sent", async () => {
    await verify("a");
    publish("acme.test", "FAILED");
    const send = env.EMAIL!.send;
    env.EMAIL!.send = async () => {
      throw new Error("provider down");
    };
    await checkSenderDomains(env, later(1)).finally(() => (env.EMAIL!.send = send));
    expect(mail).toEqual([]);
    await checkSenderDomains(env, later(2));
    await checkSenderDomains(env, later(3));
    expect(mail.map((m) => m.to)).toEqual(["owner@a.test"]);
  });

  it("removing an address keeps the identity a newer claim of the domain made", async () => {
    await verify("a");
    sqlite.exec("UPDATE stripe_connections SET sender_domain_status = 'lost' WHERE id = 'c_a'");
    const db = harness.db as ReturnType<typeof createInMemoryDb>["db"];
    const update = db.update.bind(db);
    // Another account takes the domain between the remove's read and its write.
    vi.spyOn(db, "update").mockImplementationOnce((table) => {
      sqlite.exec(
        `UPDATE stripe_connections SET sender_domain = NULL WHERE id = 'c_a';
         UPDATE stripe_connections SET sender_domain = 'acme.test', sender_domain_status = 'proven' WHERE id = 'c_b'`,
      );
      return update(table);
    });
    await removeSenderDomain(env, "a");
    expect(identities.has("acme.test")).toBe(true);
  });

  it("removes the claim and SES's identity, and the claim even when SES is down", async () => {
    await verify("a");
    await removeSenderDomain(env, "a");
    expect(identities.size).toBe(0);
    await verify("a");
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
    await putRecord("a");
    await post(env, { _action: "domain-check" });
    expect(await render(env)).toContain("Record found");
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
