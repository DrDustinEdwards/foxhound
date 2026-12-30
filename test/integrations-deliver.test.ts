import { createHmac } from "node:crypto";

import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DAY_MS, HOUR_MS } from "~/lib/constants";
import { readEndpoint } from "~/lib/integrations/endpoint";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addTool, ENCRYPTION, SECRET } from "./helpers/integrations";
import { addAccount, addFailedPayment } from "./helpers/seed";

const harness = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));
const email = vi.hoisted(() => ({ send: vi.fn(async () => ({ status: "sent" })) }));
vi.mock("~/lib/email/send", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/email/send")>()),
  sendRenderedTransactionalEmail: email.send,
}));

const { deliverEvents } = await import("~/lib/integrations/deliver.server");
const { resendDelivery, enableIntegration } = await import("~/lib/integrations/store.server");
const { sweepAccountEvents } = await import("~/lib/cron/retention");

let sqlite: Database.Database;
let db: ReturnType<typeof createInMemoryDb>["db"];
const fetched = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const status = (code: number) =>
  fetched.mockImplementation(async () => new Response(null, { status: code }));

beforeEach(() => {
  ({ sqlite, db } = createInMemoryDb());
  harness.db = db;
  addAccount(sqlite, { notificationEmail: "owner@example.test" });
  fetched.mockReset();
  email.send.mockClear();
  vi.stubGlobal("fetch", fetched);
});
afterEach(() => vi.unstubAllGlobals());

let payments = 0;
const fail = () => addFailedPayment(sqlite, { id: `fp_${++payments}`, detectedAt: new Date() });
const later = (ms: number) => new Date(Date.now() + 1000 + ms);
const deliver = (ms = 0) => deliverEvents(ENCRYPTION, later(ms));
const delivery = () =>
  sqlite
    .prepare(
      "SELECT id, attempts, next_attempt_at AS next, delivered_at AS delivered, last_result AS result FROM event_deliveries ORDER BY rowid",
    )
    .all() as {
    id: string;
    attempts: number;
    next: number | null;
    delivered: number | null;
    result: string | null;
  }[];
const tool = () =>
  sqlite.prepare("SELECT disabled_at AS off, failing_since AS failing FROM integrations").get() as {
    off: number | null;
    failing: number | null;
  };

describe("a delivery", () => {
  it("is signed the way Standard Webhooks says, sent once, and never follows a redirect", async () => {
    await addTool(sqlite);
    const id = fail();
    status(204);
    await deliver();
    await deliver(HOUR_MS);

    expect(fetched).toHaveBeenCalledTimes(1);
    const [url, init] = fetched.mock.calls[0]!;
    expect(url).toBe("https://hooks.example.com/in");
    expect(init).toMatchObject({ method: "POST", redirect: "manual" });
    const headers = init.headers as Record<string, string>;
    const signed = `${headers["webhook-id"]}.${headers["webhook-timestamp"]}.${init.body}`;
    const key = Buffer.from(SECRET.slice("whsec_".length), "base64");
    expect(headers["webhook-signature"]).toBe(
      `v1,${createHmac("sha256", key).update(signed).digest("base64")}`,
    );
    expect(Math.abs(Number(headers["webhook-timestamp"]) - Date.now() / 1000)).toBeLessThan(5);
    expect(JSON.parse(String(init.body))).toMatchObject({
      id: headers["webhook-id"],
      type: "payment.failed",
      data: { object: "payment", id, amount: 5000, amount_text: "$50.00" },
    });
    expect(delivery()[0]).toMatchObject({ next: null, result: "204" });
    expect(delivery()[0]!.delivered).not.toBeNull();
  });

  it("is a Slack message on a Slack channel, with the customer's text escaped", async () => {
    await addTool(
      sqlite,
      { kind: "slack", externalId: "T:C" },
      { url: "https://hooks.slack.com/services/T/B/x" },
    );
    addFailedPayment(sqlite, {
      id: "fp_s",
      detectedAt: new Date(),
      customerName: "<!channel> & co",
    });
    status(200);
    await deliver();
    const body = JSON.parse(String(fetched.mock.calls[0]![1].body)) as {
      blocks: { text: { text: string } }[];
    };
    expect(body.blocks[0]!.text.text).toContain("*$50.00 payment failed*");
    expect(body.blocks[0]!.text.text).toContain("&lt;!channel&gt; &amp; co");
  });
});

describe("a failure", () => {
  it("is tried again later with the same id, and the rest go ahead of it", async () => {
    await addTool(sqlite);
    fail();
    status(500);
    await deliver();
    await deliver(30_000);
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(tool().failing).not.toBeNull();

    fail();
    fetched.mockImplementation(
      async (_url, { body }) =>
        new Response(null, { status: String(body).includes(`"fp_${payments}"`) ? 200 : 500 }),
    );
    await deliver(2 * 60_000);
    expect(delivery().map((d) => d.result)).toEqual(["500", "200"]);
    fetched.mockClear();
    sqlite.exec("UPDATE event_deliveries SET next_attempt_at = 0, delivered_at = NULL");

    status(200);
    await deliver(3 * 60_000);
    expect(fetched).toHaveBeenCalledTimes(2);
    expect(delivery().every((d) => d.delivered !== null)).toBe(true);
    expect(tool().failing).toBeNull();
  });

  it("a redirect and a lost connection are failures, and only the kind is kept", async () => {
    await addTool(sqlite);
    fail();
    status(302);
    await deliver();
    expect(delivery()[0]!.result).toBe("302");
    fetched.mockRejectedValue(new Error("connect https://hooks.example.com/in?key=private"));
    await deliver(2 * 60_000);
    expect(delivery()[0]!.result).toBe("unreachable");
  });

  it("the event is given up after the last wait", async () => {
    await addTool(sqlite);
    fail();
    status(500);
    for (let hours = 0; hours < 100; hours += 1) await deliver(hours * HOUR_MS);
    expect(delivery()[0]).toMatchObject({ attempts: 9, next: null, delivered: null });
    expect(tool().off).toBeNull();
  });

  it("five days without one arriving turns it off and tells the merchant once", async () => {
    await addTool(sqlite);
    fail();
    status(500);
    await deliver();
    await deliver(4 * DAY_MS);
    expect(tool().off).toBeNull();
    fail();
    await deliver(6 * DAY_MS);
    expect(tool().off).not.toBeNull();
    expect(delivery().every((d) => d.next === null)).toBe(true);
    expect(email.send).toHaveBeenCalledTimes(1);

    fail();
    await deliver(7 * DAY_MS);
    expect(email.send).toHaveBeenCalledTimes(1);

    await enableIntegration(db, "acct_1", "int_1");
    fail();
    status(200);
    fetched.mockClear();
    await deliver(7 * DAY_MS);
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it("410 turns it off at once; a Zap that was turned off sends no email, one that broke does", async () => {
    sqlite.exec(
      "INSERT INTO api_keys (id, account_id, key_hash, scope, created_at) VALUES ('k', 'acct_1', 'h', 'integration', 1)",
    );
    await addTool(sqlite, { apiKeyId: "k" });
    fail();
    status(410);
    await deliver();
    expect(tool().off).not.toBeNull();
    expect(email.send).not.toHaveBeenCalled();

    await enableIntegration(db, "acct_1", "int_1");
    fail();
    status(500);
    await deliver();
    await deliver(6 * DAY_MS);
    expect(email.send).toHaveBeenCalledTimes(1);
  });

  it("a dead endpoint with a backlog goes behind every other tool", async () => {
    addAccount(sqlite, { id: "acct_2" });
    await addTool(sqlite, {}, { url: "https://dead.example.com/in", secret: SECRET });
    fail();
    fail();
    fail();
    status(500);
    await deliver();
    // As many working tools as are served at once, so the dead one cannot start until one of them is done. Which of
    // the tools served side by side sends first is chance.
    for (const n of [2, 3, 4, 5, 6, 7]) {
      await addTool(sqlite, { id: `int_${n}`, accountId: "acct_2" });
    }
    addFailedPayment(sqlite, { id: "fp_b", accountId: "acct_2", detectedAt: new Date() });
    fetched.mockClear();
    await deliver(2 * 60_000);
    const urls = fetched.mock.calls.map(([url]) => url);
    expect(urls).toHaveLength(7);
    expect(urls[0]).toBe("https://hooks.example.com/in");
  });

  it("one endpoint that cannot be opened does not stop another account's", async () => {
    addAccount(sqlite, { id: "acct_2" });
    await addTool(sqlite, { sealedConfig: "v1:broken" });
    await addTool(sqlite, { id: "int_2", accountId: "acct_2" });
    fail();
    addFailedPayment(sqlite, { id: "fp_b", accountId: "acct_2", detectedAt: new Date() });
    status(200);
    await expect(deliver()).rejects.toThrow("1 of 2 tools not served: int_1");
    expect(fetched).toHaveBeenCalledTimes(1);
  });
});

describe("what is not sent", () => {
  it("a closed account's events, and one whose payment is gone", async () => {
    await addTool(sqlite);
    fail();
    sqlite.exec("UPDATE accounts SET cancelled_at = 1");
    await deliver();
    sqlite.exec(
      "UPDATE accounts SET cancelled_at = NULL; UPDATE failed_payments SET deleted_at = 1",
    );
    await deliver();
    expect(fetched).not.toHaveBeenCalled();
    expect(delivery()[0]!.next).toBeNull();
  });
});

it("Resend sends it again, for its own account only, and not while its connection is off", async () => {
  await addTool(sqlite);
  fail();
  status(200);
  await deliver();
  const [{ id }] = delivery();
  expect(await resendDelivery(db, "acct_2", id, new Date())).toBe("off");
  await deliver(HOUR_MS);
  expect(fetched).toHaveBeenCalledTimes(1);
  expect(await resendDelivery(db, "acct_1", id, new Date())).toBe("queued");
  // Asked again before that try has gone: the waiting try is left as it is, with the tries it has counted.
  sqlite.exec("UPDATE event_deliveries SET attempts = 3");
  expect(await resendDelivery(db, "acct_1", id, new Date())).toBe("waiting");
  expect(sqlite.prepare("SELECT attempts FROM event_deliveries").get()).toEqual({ attempts: 3 });
  await deliver(HOUR_MS);
  expect(fetched).toHaveBeenCalledTimes(2);
  sqlite.exec("UPDATE integrations SET disabled_at = 1");
  expect(await resendDelivery(db, "acct_1", id, new Date())).toBe("off");
});

it("events and their deliveries are deleted after 30 days", async () => {
  await addTool(sqlite);
  fail();
  fail();
  sqlite
    .prepare("UPDATE account_events SET occurred_at = ? WHERE rowid = 1")
    .run(Date.now() - 31 * DAY_MS);
  expect(await sweepAccountEvents(ENCRYPTION)).toEqual({ rowsProcessed: 1 });
  expect(delivery()).toHaveLength(1);
});

describe("an endpoint", () => {
  it.each([
    "https://example.com/hooks?a=1",
    "https://hooks.zapier.com/hooks/standard/1/abc/",
    " https://EXAMPLE.com. ",
  ])("%s is taken", (url) => expect(readEndpoint(url)).not.toBeNull());

  it.each([
    "http://example.com",
    "https://localhost/x",
    "https://127.0.0.1/",
    "https://2130706433/",
    "https://0x7f.1/",
    "https://[::1]/",
    "https://10.0.0.8/",
    "https://printer.local/",
    "https://db.internal./",
    "https://user:pass@example.com/",
    "https://example.com:8443/",
    "https://foxhoundapp.com/api/v1/webhooks",
    "https://www.foxhoundapp.com/",
    "ftp://example.com",
    "example.com",
    "",
    `https://example.com/${"x".repeat(2000)}`,
  ])("%s is refused", (url) => expect(readEndpoint(url)).toBeNull());
});
