import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DAY_MS, HOUR_MS } from "~/lib/constants";
import { listensTo, EVENT_TYPES } from "~/lib/integrations/events";
import { linePath, lineHtml, readLinePath } from "~/lib/integrations/progress-line";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addTool, ENCRYPTION } from "./helpers/integrations";
import { addAccount, addFailedPayment, addStep } from "./helpers/seed";

// One payment or dispute is one Slack message: written once, redrawn as it moves on, and its outcome said under it.

const harness = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));
const { deliverEvents } = await import("~/lib/integrations/deliver.server");

const HOOK = "https://hooks.slack.com/services/T/B/x";
let sqlite: Database.Database;
interface Block {
  type: string;
  text?: { text: string };
  image_url?: string;
  alt_text?: string;
  title?: { text: string };
  elements?: { text: string }[];
}
interface Sent {
  method: string;
  ts?: string;
  thread_ts?: string;
  reply_broadcast?: boolean;
  text: string;
  blocks?: Block[];
}
let sent: Sent[];
let refuse: Record<string, string>;

beforeEach(async () => {
  const made = createInMemoryDb();
  sqlite = made.sqlite;
  harness.db = made.db;
  sent = [];
  refuse = {};
  vi.stubGlobal("fetch", async (input: string | URL, init: RequestInit) => {
    const method = String(input).replace("https://slack.com/api/", "");
    sent.push({ method, ...(JSON.parse(String(init.body)) as Omit<Sent, "method">) });
    return Response.json(
      refuse[method] ? { ok: false, error: refuse[method] } : { ok: true, ts: `${sent.length}.0` },
    );
  });
  addAccount(sqlite);
  await addTool(
    sqlite,
    { kind: "slack", externalId: "T:C", events: listensTo("slack", EVENT_TYPES) },
    { url: HOOK, token: "xoxb-1" },
  );
});
afterEach(() => vi.unstubAllGlobals());

const deliver = () =>
  deliverEvents(
    { ...ENCRYPTION, BETTER_AUTH_URL: "https://foxhoundapp.test" } as unknown as Env,
    later(),
  );
let clock = 0;
const later = () => new Date(Date.now() + 1000 + (clock += 60_000));
const failedAt = new Date(Date.now() - 2 * DAY_MS);
const fail = () => {
  addFailedPayment(sqlite, {
    detectedAt: failedAt,
    customerName: "Sam",
    planName: "Pro",
    declineCode: "insufficient_funds",
  });
  addStep(sqlite, "fp_1", "retry_early", 4);
  addStep(sqlite, "fp_1", "email_day1", 24);
  addStep(sqlite, "fp_1", "retry_day2", 48);
  addStep(sqlite, "fp_1", "email_day7", 168);
};
const ran = (type: string, hours: number, result: string) =>
  sqlite
    .prepare("UPDATE recovery_steps SET executed_at = ?, result = ? WHERE step_type = ?")
    .run(failedAt.getTime() + hours * HOUR_MS, result, type);
const recovered = (hours: number, cents = 5000) => {
  sqlite
    .prepare(
      "INSERT INTO recovered_payments (id, account_id, failed_payment_id, recovered_at, amount_cents, currency, recovery_method, refunded_cents) VALUES ('rp', 'acct_1', 'fp_1', ?, ?, 'usd', 'x', 0)",
    )
    .run(failedAt.getTime() + hours * HOUR_MS, cents);
  sqlite.exec("UPDATE failed_payments SET status = 'recovered'");
};
const image = (message: Sent) => message.blocks!.find((block) => block.type === "image");
const note = (message: Sent) => message.blocks!.find(({ type }) => type === "context")?.elements;

describe("a failed payment's message", () => {
  it("is written once, fills in as steps run, and says the outcome under it", async () => {
    fail();
    await deliver();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      method: "chat.postMessage",
      channel: "C",
      text: "$50.00 payment failed: Sam, Pro",
    });
    expect(image(sent[0]!)).toMatchObject({
      image_url: "https://foxhoundapp.test/line/soft/PFailed-r4h-e1d-r2d-e7d.png?v=2",
      title: { text: "Soft decline: insufficient funds" },
      alt_text:
        "To come: card retry at 4 hours, email on day 1, card retry on day 2, email on day 7.",
    });

    ran("retry_early", 4, "retry_card_declined");
    // Held back: the line passes it and it stays gray.
    ran("email_day1", 24, "email_skipped_sends_off");
    await deliver();
    expect(sent.slice(1).map(({ method, ts }) => [method, ts])).toEqual([
      ["chat.update", "1.0"],
      ["chat.update", "1.0"],
    ]);
    expect(image(sent[2]!)!.image_url).toContain("/PFailed-R4h-e1d-r2d-e7d.png");
    expect(note(sent[2]!)![0]!.text).toMatch(/^Next: card retry /);

    sent = [];
    ran("retry_day2", 48, "retry_succeeded");
    recovered(48);
    await deliver();
    expect(sent.at(-2)).toMatchObject({ method: "chat.update", ts: "1.0" });
    expect(sent.at(-2)!.blocks![0]!.text!.text).toBe("*$50.00 recovered*\nSam, Pro");
    expect(image(sent.at(-2)!)!.image_url).toContain("/PFailed-R4h-e1d-W2d-e7d.png");
    expect(sent.at(-1)).toMatchObject({
      method: "chat.postMessage",
      thread_ts: "1.0",
      reply_broadcast: true,
      text: "$50.00 recovered. Paid by the card retry on day 2",
    });
  });

  it("a payment the customer made puts its own green stop on the line, and a part is said", async () => {
    fail();
    ran("retry_early", 4, "retry_card_declined");
    recovered(30, 3000);
    await deliver();
    expect(image(sent[0]!)!.image_url).toContain("/PFailed-R4h-W1d-e1d-r2d-e7d.png");
    expect(sent[0]!.text).toBe("$30.00 of $50.00 recovered: Sam, Pro");
    expect(note(sent[0]!)![0]!.text).toBe("Paid on day 1");
  });

  it("a payment made within the hour is told in minutes", async () => {
    fail();
    recovered(5 / 60);
    await deliver();
    const path = image(sent[0]!)!.image_url!;
    expect(path).toContain("/line/soft/PFailed-W5m-r4h-e1d-r2d-e7d.png?v=2");
    expect(readLinePath("soft", new URL(path).pathname.split("/").at(-1)!)).not.toBeNull();
    expect(note(sent[0]!)![0]!.text).toBe("Paid after 5 minutes");
  });

  it("a step with no message to redraw, or whose message was deleted, writes nothing", async () => {
    sqlite.exec("UPDATE integrations SET events = '[\"payment.progress\"]'");
    fail();
    ran("retry_early", 4, "retry_card_declined");
    await deliver();
    expect(sent).toEqual([]);
  });

  it("an outcome whose message was deleted is written anew", async () => {
    fail();
    await deliver();
    refuse["chat.update"] = "message_not_found";
    ran("retry_early", 4, "retry_card_declined");
    await deliver();
    expect(sent.map(({ method }) => method)).toEqual(["chat.postMessage", "chat.update"]);
    recovered(30);
    await deliver();
    expect(sent.at(-1)).toMatchObject({
      method: "chat.postMessage",
      text: "$50.00 recovered: Sam, Pro",
    });
    expect(sent.at(-1)!.thread_ts).toBeUndefined();
  });

  it("one that ends unpaid only redraws its message", async () => {
    fail();
    await deliver();
    sqlite.exec("UPDATE failed_payments SET status = 'failed_unrecovered'");
    await deliver();
    expect(sent.map(({ method, text }) => [method, text])).toEqual([
      ["chat.postMessage", "$50.00 payment failed: Sam, Pro"],
      ["chat.update", "$50.00 payment not recovered: Sam, Pro"],
    ]);
  });

  it("many at once share one message after the first five, and one of them recovered gets its own", async () => {
    for (let n = 1; n <= 8; n += 1)
      addFailedPayment(sqlite, { id: `p${n}`, detectedAt: new Date() });
    await deliver();
    expect(sent.map(({ method, ts, text }) => [method, ts, text]).slice(5)).toEqual([
      ["chat.postMessage", undefined, "1 more payment failed: $50.00"],
      ["chat.update", "6.0", "2 more payments failed: $100.00"],
      ["chat.update", "6.0", "3 more payments failed: $150.00"],
    ]);
    sent = [];
    sqlite.exec(
      "INSERT INTO recovered_payments (id, account_id, failed_payment_id, recovered_at, amount_cents, currency, recovery_method, refunded_cents) SELECT 'rp', 'acct_1', 'p8', detected_at + 1, 5000, 'usd', 'x', 0 FROM failed_payments WHERE id = 'p8'",
    );
    await deliver();
    expect(sent).toMatchObject([
      { method: "chat.postMessage", text: "$50.00 recovered: buyer@example.test" },
    ]);
  });

  describe("a message shared by a burst", () => {
    const failMore = (from: number, to: number) => {
      for (let n = from; n <= to; n += 1)
        addFailedPayment(sqlite, { id: `p${n}`, detectedAt: new Date() });
      return deliver();
    };
    beforeEach(async () => {
      await failMore(1, 7);
      sent = [];
    });
    const said = () => sent.map(({ method, text }) => [method, text]);

    it("counts its first payments after they have left the window", async () => {
      sqlite.exec(
        "UPDATE account_events SET occurred_at = occurred_at - 1200000 WHERE subject_id = 'p6'",
      );
      await failMore(8, 8);
      expect(said()).toEqual([["chat.update", "3 more payments failed: $150.00"]]);
    });

    it("is written anew once deleted, and keeps its count", async () => {
      refuse["chat.update"] = "message_not_found";
      await failMore(8, 8);
      refuse = {};
      await failMore(9, 9);
      expect(said()).toEqual([
        ["chat.update", "3 more payments failed: $150.00"],
        ["chat.postMessage", "3 more payments failed: $150.00"],
        ["chat.update", "4 more payments failed: $200.00"],
      ]);
    });

    it("is said once by the webhook when the bot is taken out", async () => {
      refuse = { "chat.update": "not_in_channel", "chat.postMessage": "not_in_channel" };
      await failMore(8, 10);
      expect(said().filter(([method]) => method === HOOK)).toEqual([
        [HOOK, "Many payments are failing"],
      ]);
    });

    it("is all that is said of a payment that ends unpaid", async () => {
      sqlite.exec("UPDATE failed_payments SET status = 'failed_unrecovered' WHERE id = 'p7'");
      await deliver();
      expect(
        sqlite
          .prepare("SELECT count(*) AS n FROM account_events WHERE type = 'payment.unrecovered'")
          .get(),
      ).toEqual({ n: 1 });
      expect(sent).toEqual([]);
    });
  });

  it("many at once say so once where only the webhook may write", async () => {
    refuse["chat.postMessage"] = "channel_not_found";
    for (let n = 1; n <= 9; n += 1)
      addFailedPayment(sqlite, { id: `p${n}`, detectedAt: new Date() });
    await deliver();
    const byHook = () => sent.filter(({ method }) => method === HOOK).map(({ text }) => text);
    expect(byHook().slice(5)).toEqual(["Many payments are failing"]);
    sent = [];
    sqlite.exec(
      "UPDATE failed_payments SET status = 'failed_unrecovered' WHERE id IN ('p1', 'p9')",
    );
    await deliver();
    expect(byHook()).toEqual(["$50.00 payment not recovered: buyer@example.test"]);
  });

  it("where the bot may not post, the channel's webhook does, and steps are left out", async () => {
    refuse["chat.postMessage"] = "channel_not_found";
    fail();
    await deliver();
    ran("retry_early", 4, "retry_card_declined");
    await deliver();
    expect(sent.map(({ method }) => method)).toEqual(["chat.postMessage", HOOK]);
  });

  it("a removed app turns the channel off", async () => {
    refuse["chat.postMessage"] = "account_inactive";
    fail();
    await deliver();
    expect(sqlite.prepare("SELECT disabled_at AS off FROM integrations").get()).not.toEqual({
      off: null,
    });
  });
});

describe("a dispute's message", () => {
  it("is opened, submitted, and decided on one line", async () => {
    sqlite
      .prepare(
        "INSERT INTO disputes (id, account_id, stripe_dispute_id, stripe_charge_id, stripe_customer_id, customer_name, amount_cents, currency, reason, status, state, evidence_deadline, created_at) VALUES ('d', 'acct_1', 'dp', 'ch', 'cus', 'Sam', 4200, 'usd', 'product_not_received', 'needs_response', 'pending_review', ?, ?)",
      )
      .run(Date.now() + 9 * DAY_MS, Date.now());
    await deliver();
    expect(image(sent[0]!)).toMatchObject({
      image_url: "https://foxhoundapp.test/line/dispute/POpened-eSubmitted-eDecided.png?v=2",
      title: { text: "Product not received" },
    });
    expect(JSON.stringify(sent[0]!.blocks![0])).toMatch(
      /Sam\\n<!date\^\d+\^Respond by \{date_short_pretty\}/,
    );
    expect(note(sent[0]!)).toBeUndefined();
    sqlite.exec("UPDATE disputes SET state = 'submitted', submitted_at = 1");
    await deliver();
    sqlite.exec("UPDATE disputes SET state = 'resolved_lost'");
    await deliver();
    expect(sent.map(({ method, text }) => [method, text])).toEqual([
      ["chat.postMessage", "$42.00 dispute opened: Sam"],
      ["chat.update", "$42.00 dispute response submitted: Sam"],
      ["chat.update", "$42.00 dispute lost: Sam"],
      ["chat.postMessage", "$42.00 dispute lost"],
    ]);
    expect(image(sent[2]!)!.image_url).toContain("/POpened-PSubmitted-LLost.png");
  });
});

describe("the line's address", () => {
  it("reads back what was written, and nothing else", () => {
    const stops = [
      { mark: "retry", reached: true, label: "4h" },
      { mark: "email", reached: false, label: "1d" },
    ] as const;
    const path = linePath("soft", [...stops]);
    expect(path).toBe("/line/soft/R4h-e1d.png?v=2");
    expect(readLinePath("soft", "R4h-e1d.png")).toEqual({ kind: "soft", stops });
    for (const [kind, file] of [
      ["toString", "R4h-R1d.png"],
      ["soft", "R4h-R1d"],
      ["soft", "R4h.png"],
      ["soft", ".png"],
      ["soft", "x4h-R1d.png"],
      ["soft", "RHello-R1d.png"],
      ["soft", `${Array.from({ length: 13 }, () => "R4h").join("-")}.png`],
    ])
      expect(readLinePath(kind!, file!)).toBeNull();
    expect(lineHtml("soft", [...stops])).toContain(">4h</div>");
  });
});
