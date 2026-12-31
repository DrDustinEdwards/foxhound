import type Database from "better-sqlite3";
import { hmacSha256Hex } from "@dustinedwards/site-runtime/encoding";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addTool, ENCRYPTION } from "./helpers/integrations";
import { merchantContext } from "./helpers/merchant-context";
import { makeRateLimiterNamespace } from "./helpers/rate-limiter";
import { addAccount, addFailedPayment, addStep } from "./helpers/seed";

// Slack and Intercom: approving Foxhound in them, and what they send us after.

const harness = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

const { toolReply } = await import("~/lib/integrations/calls.server");
const { openConfig } = await import("~/lib/integrations/store.server");
const connect = await import("~/routes/app/settings/integrations-connect");
const page = await import("~/routes/app/settings/integrations");

const ORIGIN = "https://foxhoundapp.test";
const HOOK = "https://hooks.slack.com/services/T1/B1/x";

let sqlite: Database.Database;
let env: Env;
/** Every request made to the tools, and what each address answers. */
let sent: { url: string; body: string; auth: string | null }[];
let answers: Record<string, unknown>;

beforeEach(() => {
  const made = createInMemoryDb();
  sqlite = made.sqlite;
  harness.db = made.db;
  addAccount(sqlite, { id: "acct_1" });
  addAccount(sqlite, { id: "acct_2" });
  env = {
    ...ENCRYPTION,
    BETTER_AUTH_URL: ORIGIN,
    SLACK_CLIENT_ID: "slack-id",
    SLACK_CLIENT_SECRET: "slack-shh",
    SLACK_SIGNING_SECRET: "slack-sign",
    INTERCOM_CLIENT_ID: "icm-id",
    INTERCOM_CLIENT_SECRET: "icm-shh",
    RATE_LIMITER: makeRateLimiterNamespace(),
  } as unknown as Env;
  sent = [];
  answers = {
    "https://slack.com/api/oauth.v2.access": {
      ok: true,
      access_token: "xoxb-1",
      team: { id: "T1", name: "Acme" },
      incoming_webhook: { channel: "#billing", channel_id: "C1", url: HOOK },
    },
    "https://slack.com/api/chat.postMessage": { ok: true, ts: "1.1" },
    "https://slack.com/api/apps.uninstall": { ok: true },
    "https://slack.com/api/auth.test": { ok: true },
    "https://api.intercom.io/auth/eagle/token": { token: "icm-token" },
    "https://api.eu.intercom.io/me": { app: { id_code: "wk_1", name: "Acme Help" } },
    "https://api.intercom.io/auth/uninstall": {},
  };
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    sent.push({
      url,
      body: String(init?.body ?? ""),
      auth: new Headers(init?.headers).get("authorization"),
    });
    return url in answers
      ? Response.json(answers[url])
      : Response.json({ error: "no" }, { status: 401 });
  });
});
afterEach(() => vi.unstubAllGlobals());

const rows = () =>
  sqlite
    .prepare("SELECT account_id, kind, label, external_id, events, disabled_at FROM integrations")
    .all() as {
    account_id: string;
    kind: string;
    label: string;
    external_id: string;
    events: string | null;
    disabled_at: number | null;
  }[];

async function visit(
  tool: string,
  {
    step,
    query = "",
    cookie = "",
    role = "owner",
    accountId = "acct_1",
  }: Record<string, string> = {},
) {
  try {
    const response = (await connect.loader({
      context: merchantContext({ accountId: accountId!, role, env }),
      request: new Request(`${ORIGIN}/settings/integrations/${tool}/${step ?? ""}${query}`, {
        headers: { Cookie: cookie! },
      }),
      params: { tool, step },
    } as never)) as Response;
    const to = new URL(response.headers.get("location")!, ORIGIN);
    return {
      to,
      cookie: response.headers.get("set-cookie")!.split(";")[0]!,
      outcome: to.searchParams.get("outcome"),
    };
  } catch (thrown) {
    return { status: (thrown as { init?: { status?: number } }).init?.status };
  }
}

/** The whole trip: out to the tool, and back with a code. */
async function approve(tool: string, accountId = "acct_1") {
  const out = await visit(tool, { accountId });
  const state = out.to!.searchParams.get("state")!;
  return visit(tool, {
    step: "callback",
    query: `?code=c1&state=${encodeURIComponent(state)}`,
    cookie: out.cookie!,
    accountId,
  });
}

describe("approving Foxhound in a tool", () => {
  it("asks Slack for a channel and the command alone, and comes back connected", async () => {
    const out = await visit("slack");
    expect(out.to!.origin + out.to!.pathname).toBe("https://slack.com/oauth/v2/authorize");
    expect(Object.fromEntries(out.to!.searchParams)).toMatchObject({
      client_id: "slack-id",
      scope: "incoming-webhook,commands,chat:write,chat:write.public",
      redirect_uri: `${ORIGIN}/settings/integrations/slack/callback`,
    });
    expect((await approve("slack")).outcome).toBe("connected");
    const [row] = rows();
    expect(row).toMatchObject({
      account_id: "acct_1",
      label: "#billing in Acme",
      external_id: "T1:C1",
    });
    expect(row!.events).not.toContain("payment.email_sent");
    expect(row!.events).toContain("payment.failed");
    // The channel says so itself.
    expect(sent.at(-1)).toMatchObject({
      url: "https://slack.com/api/chat.postMessage",
      auth: "Bearer xoxb-1",
    });
    expect(sent.at(-1)!.body).toContain('"channel":"C1"');
    expect(sent.at(-1)!.body).toContain("connected to this channel");
  });

  it("finds an Intercom workspace in whichever region it is", async () => {
    expect((await approve("intercom")).outcome).toBe("connected");
    const hosts = ["", "?region=eu", "?region=evil.example"].map(
      async (query) => (await visit("intercom", { query })).to!.host,
    );
    expect(await Promise.all(hosts)).toEqual([
      "app.intercom.com",
      "app.eu.intercom.com",
      "app.intercom.com",
    ]);
    expect(rows()).toMatchObject([
      { kind: "intercom", label: "Acme Help", external_id: "wk_1", events: null },
    ]);
  });

  it("renews the same channel, keeping its events, and refuses it to another account", async () => {
    await approve("slack");
    sqlite.exec(`UPDATE integrations SET events = '["dispute.won"]', disabled_at = 1`);
    expect((await approve("slack")).outcome).toBe("connected");
    expect(rows()).toMatchObject([{ events: '["dispute.won"]', disabled_at: null }]);
    expect((await approve("slack", "acct_2")).outcome).toBe("taken");
    expect(rows()).toHaveLength(1);
  });

  it("at the account's limit, connects nothing and takes Foxhound back out of the workspace", async () => {
    for (let i = 0; i < 100; i += 1) await addTool(sqlite, { id: `int_${i}` });
    expect((await approve("slack")).outcome).toBe("full");
    expect(rows().filter((row) => row.kind === "slack")).toEqual([]);
    expect(sent.at(-1)!.url).toBe("https://slack.com/api/apps.uninstall");
    expect(sent.at(-1)!.body).toContain("token=xoxb-1");
  });

  it("connects nothing for a state this browser does not hold, or one from another account", async () => {
    const out = await visit("slack");
    const query = `?code=c1&state=${encodeURIComponent(out.to!.searchParams.get("state")!)}`;
    expect((await visit("slack", { step: "callback", query })).outcome).toBe("expired");
    expect((await visit("slack", { step: "callback", query: "?code=c1" })).outcome).toBe("expired");
    expect(
      (await visit("slack", { step: "callback", query, cookie: out.cookie!, accountId: "acct_2" }))
        .outcome,
    ).toBe("switched");
    expect(sent).toEqual([]);
    expect(rows()).toEqual([]);
  });

  it("says when it was canceled or refused", async () => {
    const out = await visit("slack");
    const state = encodeURIComponent(out.to!.searchParams.get("state")!);
    const back = (query: string) =>
      visit("slack", { step: "callback", query, cookie: out.cookie! });
    expect((await back(`?error=access_denied&state=${state}`)).outcome).toBe("canceled");
    answers["https://slack.com/api/oauth.v2.access"] = { ok: false, error: "invalid_code" };
    expect((await back(`?code=c1&state=${state}`)).outcome).toBe("refused");
    expect(rows()).toEqual([]);
  });

  it("does not start for a canceled account", async () => {
    sqlite.prepare("UPDATE accounts SET cancelled_at = 1 WHERE id = 'acct_1'").run();
    expect((await visit("intercom")).outcome).toBe("closed");
  });

  it("is the owner's to do, and only for a tool this deployment has secrets for", async () => {
    expect((await visit("slack", { role: "member" })).outcome).toBe("owner");
    (env as { SLACK_SIGNING_SECRET?: string }).SLACK_SIGNING_SECRET = undefined;
    expect((await visit("slack")).status).toBe(404);
    expect((await visit("zendesk")).status).toBe(404);
    expect((await visit("intercom", { step: "elsewhere" })).status).toBe(404);
  });
});

let said: string | undefined;
async function change(fields: Record<string, string | string[]>) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields))
    for (const each of [value].flat()) form.append(name, each);
  const result = (await page.action({
    context: merchantContext({ accountId: "acct_1", env }),
    request: new Request(`${ORIGIN}/settings/integrations`, { method: "POST", body: form }),
    params: {},
  } as never)) as unknown as { data: { ok: boolean; message?: string } };
  said = result.data.message;
  return result.data.ok;
}

describe("a connection's own settings", () => {
  it("chooses a channel's events, and not a Zap's or a helpdesk's", async () => {
    const own = await addTool(sqlite, { kind: "slack", externalId: "T1:C1" });
    expect(await change({ _action: "set_events", id: own, events: ["dispute.won"] })).toBe(true);
    expect(rows()[0]!.events).toBe('["dispute.won","payment.progress"]');
    expect(await change({ _action: "set_events", id: own, events: ["payment.email_sent"] })).toBe(
      false,
    );
    expect(await change({ _action: "set_events", id: own })).toBe(false);
    const desk = await addTool(sqlite, { id: "int_2", kind: "intercom", events: null });
    expect(await change({ _action: "set_events", id: desk, events: ["dispute.won"] })).toBe(false);
  });

  it("removes the app from Slack with the workspace's last channel", async () => {
    const config = { url: HOOK, token: "xoxb-1" };
    await addTool(sqlite, { kind: "slack", externalId: "T1:C1" }, config);
    await addTool(
      sqlite,
      { id: "int_2", kind: "slack", externalId: "T1:C2", accountId: "acct_2" },
      config,
    );
    await change({ _action: "remove", id: "int_1" });
    expect(sent).toEqual([]);
    sqlite.exec("UPDATE integrations SET account_id = 'acct_1'");
    await change({ _action: "remove", id: "int_2" });
    expect(sent).toMatchObject([
      {
        url: "https://slack.com/api/apps.uninstall",
        body: "token=xoxb-1&client_id=slack-id&client_secret=slack-shh",
      },
    ]);
    expect(rows()).toEqual([]);
  });

  it("ends the token, and says so, when Slack keeps the app in the workspace", async () => {
    await addTool(sqlite, { kind: "slack", externalId: "T1:C1" }, { url: HOOK, token: "xoxb-1" });
    answers["https://slack.com/api/apps.uninstall"] = { ok: false, error: "no_permission" };
    answers["https://slack.com/api/auth.revoke"] = { ok: true, revoked: true };
    await change({ _action: "remove", id: "int_1" });
    expect(said).toContain("Slack may still list Foxhound");
    expect(sent.at(-1)).toMatchObject({
      url: "https://slack.com/api/auth.revoke",
      body: "token=xoxb-1",
    });
    expect(rows()).toEqual([]);
  });

  it("logs a token that Slack would not end", async () => {
    await addTool(sqlite, { kind: "slack", externalId: "T1:C1" }, { url: HOOK, token: "xoxb-1" });
    answers["https://slack.com/api/apps.uninstall"] = { ok: false, error: "no_permission" };
    answers["https://slack.com/api/auth.revoke"] = { ok: false, error: "fatal_error" };
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await change({ _action: "remove", id: "int_1" });
    expect(JSON.stringify(log.mock.calls)).toContain("no_permission, then fatal_error");
  });
});

const post = (call: string, body: string, headers: Record<string, string>) =>
  toolReply(
    new Request(`${ORIGIN}/api/tools/${call}`, { method: "POST", body, headers }),
    env,
    `/api/tools/${call}`,
  );

async function slack(call: string, body: string, { secret = "slack-sign", age = 0 } = {}) {
  const at = String(Math.floor(Date.now() / 1000) - age);
  return post(`slack/${call}`, body, {
    "X-Slack-Request-Timestamp": at,
    "X-Slack-Signature": `v0=${await hmacSha256Hex(secret, `v0:${at}:${body}`)}`,
  });
}

const typed = async (text: string, channel = "C1") => {
  const form = new URLSearchParams({ team_id: "T1", channel_id: channel, text });
  return (await (await slack("command", form.toString())).json()) as {
    response_type: string;
    text: string;
    blocks?: object[];
  };
};

const failedPayment = (accountId: string, id: string, email: string) =>
  addFailedPayment(sqlite, { id, accountId, customerEmail: email, amountCents: 2400 } as never);

describe("the /foxhound command", () => {
  beforeEach(async () => {
    await addTool(sqlite, { kind: "slack", externalId: "T1:C1" });
    failedPayment("acct_1", "fp_1", "ada@example.com");
    failedPayment("acct_2", "fp_2", "eve@example.com");
    addStep(sqlite, "fp_1", "retry_early", 4);
  });

  it("answers the person alone, for the channel's own account", async () => {
    const found = await typed("ADA@example.com");
    expect(found.response_type).toBe("ephemeral");
    expect(found.text).toContain("$24.00 failed payment");
    // The payment's own page, and its line.
    expect(JSON.stringify(found.blocks)).toContain(`"url":"${ORIGIN}/`);
    expect(JSON.stringify(found.blocks)).toContain(`${ORIGIN}/line/soft/PFailed-r4h.png`);
    expect((await typed("eve@example.com")).text).toContain("Nothing for eve@example.com");
    expect((await typed("")).text).toContain("Being recovered: $24.00 (1)");
  });

  it("explains itself, and says nothing of any account in an unconnected channel", async () => {
    expect((await typed("help")).text).toContain("looks up one customer");
    expect((await typed("what")).text).toContain("looks up one customer");
    for (const text of ["", "ada@example.com"])
      expect((await typed(text, "C9")).text).toContain("not connected to Foxhound");
  });

  it("says nothing of the account in a channel that is turned off", async () => {
    sqlite.exec("UPDATE integrations SET disabled_at = 1");
    for (const text of ["", "ada@example.com"]) {
      const said = await typed(text);
      expect(said.text).toContain("turned off for this channel");
      expect(JSON.stringify(said)).not.toContain("24.00");
    }
  });

  it("does not let typed text become Slack markup", async () => {
    expect((await typed("<!channel>@x")).text).toContain("&lt;!channel&gt;@x");
  });
});

describe("what a tool sends", () => {
  it("is refused unsigned, signed with another secret, or old", async () => {
    const codes = [
      await slack("command", "text=", { secret: "guess" }),
      await slack("command", "text=", { age: 600 }),
      await post("slack/command", "text=", {}),
      await post("slack/events", "{}", {
        "X-Slack-Request-Timestamp": "x",
        "X-Slack-Signature": "v0=",
      }),
      await post("intercom/card", "{}", { "X-Body-Signature": "00" }),
    ].map((response) => response.status);
    expect(codes).toEqual([401, 401, 401, 401, 401]);
    // With no secret set, nothing is signed.
    (env as { SLACK_SIGNING_SECRET?: string }).SLACK_SIGNING_SECRET = "";
    expect((await slack("command", "text=", { secret: "x" })).status).toBe(401);
    expect((await post("elsewhere", "", {})).status).toBe(404);
  });

  it("Slack's address check is answered, and an uninstall ends that workspace's channels alone", async () => {
    const check = await slack("events", '{"type":"url_verification","challenge":"abc"}');
    expect(await check.json()).toEqual({ challenge: "abc" });
    expect((await slack("command", "ssl_check=1")).status).toBe(200);
    await addTool(sqlite, { kind: "slack", externalId: "T1:C1" });
    await addTool(sqlite, { id: "int_2", kind: "slack", externalId: "T1:C2" });
    await addTool(sqlite, { id: "int_3", kind: "slack", externalId: "T2:C1" });
    const uninstalled = () =>
      slack(
        "events",
        '{"type":"event_callback","team_id":"T1","event":{"type":"app_uninstalled"}}',
      );
    // Said again after the owner connected again: the token works.
    await uninstalled();
    expect(rows()).toHaveLength(3);
    answers["https://slack.com/api/auth.test"] = { ok: false, error: "account_inactive" };
    await uninstalled();
    expect(rows().map((row) => row.external_id)).toEqual(["T2:C1"]);

    // Connected again while Slack was being asked about the old token: the new connection stays.
    vi.stubGlobal("fetch", async () => {
      sqlite.exec("UPDATE integrations SET sealed_config = sealed_config || 'x'");
      return Response.json({ ok: false, error: "account_inactive" });
    });
    await slack(
      "events",
      '{"type":"event_callback","team_id":"T2","event":{"type":"app_uninstalled"}}',
    );
    expect(rows().map((row) => row.external_id)).toEqual(["T2:C1"]);
  });

  const card = async (body: object) => {
    const raw = JSON.stringify(body);
    const response = await post("intercom/card", raw, {
      "X-Body-Signature": await hmacSha256Hex("icm-shh", raw),
    });
    return JSON.stringify(await response.json());
  };

  it("Intercom's inbox shows the open conversation's customer, from its own account", async () => {
    await addTool(sqlite, { kind: "intercom", externalId: "wk_1", events: null });
    failedPayment("acct_1", "fp_1", "ada@example.com");
    failedPayment("acct_2", "fp_2", "eve@example.com");
    const ask = (email: string | null, workspace_id = "wk_1") =>
      card({ workspace_id, contact: { email } });
    addStep(sqlite, "fp_1", "retry_early", 4);
    const shown = await ask("ada@example.com");
    expect(shown).toContain("$24.00 failed payment");
    expect(shown).toContain(`"url":"${ORIGIN}/line/soft/PFailed-r4h.png?v=2"`);
    expect(shown).toContain("Next: card retry on Jan 1, 1970");
    expect(await ask("eve@example.com")).toContain("No failed payment");
    expect(await ask(null)).toContain("no email address");
    expect(await ask("ada@example.com", "wk_2")).toContain("not connected");
  });

  it("an unsigned word that Intercom was removed is checked with Intercom first", async () => {
    await addTool(
      sqlite,
      { kind: "intercom", externalId: "wk_1", events: null },
      { token: "icm-token" },
    );
    const removed = () => post("intercom/uninstalled", '{"app_id":"wk_1"}', {});
    await removed();
    expect(rows()).toHaveLength(1);
    const { fetch } = globalThis;
    for (const status of [429, 403, 200]) {
      vi.stubGlobal("fetch", async () => Response.json({}, { status }));
      await expect(removed()).rejects.toThrow(String(status));
      expect(rows()).toHaveLength(1);
    }
    vi.stubGlobal("fetch", fetch);
    delete answers["https://api.eu.intercom.io/me"];
    await removed();
    expect(rows()).toEqual([]);
  });

  it("the sealed token opens again", async () => {
    await approve("slack");
    const { sealed_config } = sqlite.prepare("SELECT sealed_config FROM integrations").get() as {
      sealed_config: string;
    };
    expect(await openConfig(env, sealed_config)).toEqual({ url: HOOK, token: "xoxb-1" });
  });
});
