import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import {
  EMAIL_FROM_ADDRESS,
  SES_CONFIGURATION_SET,
  SES_EVENTS_HEADER,
} from "~/lib/email/constants";

import { createInMemoryDb } from "./helpers/inmemory-db";

// Which way a mail leaves: Amazon SES for a merchant's own verified address, Cloudflare for everything else, read as
// each provider receives it. Then SES's events at /webhooks/ses.

const harness = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

const { sendJobEmail, sendTransactionalEmail } = await import("~/lib/email/send");
const { queryRunnableStep, toEmailContext } = await import("~/lib/cron/due-steps");
const { action } = await import("~/routes/webhooks/ses");

const EVENTS_SECRET = "s".repeat(64);
const OWN = "billing@acme.test";

let sqlite: Database.Database;
let cloudflare: EmailSendMessage[];
let ses: { request: Request; body: { FromEmailAddress: string } }[];
let sesAnswer: () => Response;

const env = (over: Record<string, unknown> = {}) =>
  ({
    BETTER_AUTH_URL: "https://foxhoundapp.test",
    SES_ACCESS_KEY_ID: "AKIDEXAMPLE",
    SES_SECRET_ACCESS_KEY: "secret-example",
    SES_EVENTS_SECRET: EVENTS_SECRET,
    EMAIL: {
      send: async (m: EmailSendMessage) => {
        cloudflare.push(m);
        return { messageId: "cf_1" };
      },
    },
    ...over,
  }) as unknown as Env;

const job = (over: Record<string, unknown> = {}) =>
  ({
    accountId: "acct_1",
    to: "buyer@example.test",
    fromName: "Acme",
    replyTo: "help@acme.test",
    sendFrom: OWN,
    subject: "Your payment did not go through",
    bodyHtml: '<p>Hello <a href="https://foxhoundapp.test/e/c/tok">Pay</a></p>',
    tracking: {
      openUrl: "https://foxhoundapp.test/e/o/tok",
      honeypotUrl: "https://foxhoundapp.test/e/h/tok",
    },
    template: "t",
    unsubscribeToken: "unsub_tok",
    physicalAddress: "1 Test Way",
    idempotencyKey: "k",
    ...over,
  }) as never;

const refusal = (status: number, type: string) =>
  new Response(JSON.stringify({ message: "no" }), {
    status,
    headers: { "x-amzn-errortype": type },
  });

beforeEach(() => {
  const made = createInMemoryDb();
  sqlite = made.sqlite;
  harness.db = made.db;
  cloudflare = [];
  ses = [];
  sesAnswer = () => Response.json({ MessageId: "ses_1" });
  vi.stubGlobal("fetch", async (input: Request) => {
    ses.push({ request: input, body: JSON.parse(await input.clone().text()) });
    return sesAnswer();
  });
});

describe("the delivery route", () => {
  it("sends a verified address's mail through SES, signed, exactly as Cloudflare would have got it", async () => {
    await sendJobEmail(env(), job({ sendFrom: null }));
    expect(ses).toHaveLength(0);
    const [same] = cloudflare;
    expect(same.from.email).toBe(EMAIL_FROM_ADDRESS);

    expect(await sendJobEmail(env(), job())).toEqual({ providerMessageId: "ses_1" });
    expect(cloudflare).toHaveLength(1);
    const [{ request, body }] = ses;
    expect(request.url).toBe("https://email.us-west-2.amazonaws.com/v2/email/outbound-emails");
    expect(request.headers.get("authorization")).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/us-west-2\/ses\/aws4_request, /,
    );
    expect(body).toEqual({
      FromEmailAddress: `"Acme" <${OWN}>`,
      Destination: { ToAddresses: ["buyer@example.test"] },
      ReplyToAddresses: ["help@acme.test"],
      ConfigurationSetName: SES_CONFIGURATION_SET,
      Content: {
        Simple: {
          Subject: { Data: same.subject, Charset: "UTF-8" },
          Body: {
            Html: { Data: same.html, Charset: "UTF-8" },
            Text: { Data: same.text, Charset: "UTF-8" },
          },
          Headers: [
            { Name: "List-Unsubscribe", Value: "<https://foxhoundapp.test/u/unsub_tok>" },
            { Name: "List-Unsubscribe-Post", Value: "List-Unsubscribe=One-Click" },
          ],
        },
      },
    });
    expect(same.html).toContain("/e/o/tok");
  });

  it("encodes a name SES would not take as it is", async () => {
    const name = `Café ${"日本".repeat(12)}`;
    await sendJobEmail(env(), job({ fromName: name }));
    const from = ses[0].body.FromEmailAddress;
    expect(from).toMatch(/^[ -~]+$/);
    const words = [...from.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)];
    expect(words.every((w) => w[0].length <= 75)).toBe(true);
    expect(words.map((w) => Buffer.from(w[1], "base64").toString()).join("")).toBe(name);
  });

  it("keeps platform mail on Cloudflare, and all mail while any SES secret is unset", async () => {
    await sendJobEmail(env(), job({ audience: "merchant" }));
    await sendTransactionalEmail(env(), { to: "a@b.test", subject: "s", bodyHtml: "<p>b</p>" });
    for (const missing of ["SES_ACCESS_KEY_ID", "SES_SECRET_ACCESS_KEY", "SES_EVENTS_SECRET"])
      await sendJobEmail(env({ [missing]: undefined }), job());
    expect(ses).toHaveLength(0);
    expect(cloudflare).toHaveLength(5);
    expect(cloudflare.every((m) => m.from.email.endsWith("foxhoundapp.com"))).toBe(true);
  });

  it("falls back to Foxhound's address when SES refuses the mail", async () => {
    sesAnswer = () => refusal(400, "MailFromDomainNotVerifiedException");
    expect(await sendJobEmail(env(), job())).toEqual({ providerMessageId: "cf_1" });
    expect(cloudflare[0].from).toEqual({ email: EMAIL_FROM_ADDRESS, name: "Acme" });
    expect(cloudflare[0].headers).toHaveProperty("List-Unsubscribe");
  });

  it("does not send a second copy when SES may have taken the first", async () => {
    for (const status of [500, 429]) {
      sesAnswer = () => refusal(status, "x");
      await expect(sendJobEmail(env(), job())).rejects.toThrow(`SES ${status}`);
    }
    sesAnswer = () => {
      throw new DOMException("timed out", "TimeoutError");
    };
    await expect(sendJobEmail(env(), job())).rejects.toThrow("timed out");
    expect(ses).toHaveLength(3);
    expect(cloudflare).toHaveLength(0);
  });

  it("reads the address from the payment's connection only while it is verified", async () => {
    sqlite.exec(`
      INSERT INTO accounts (id, name, created_at, live_sends_enabled) VALUES ('acct_1', 'Acme', 1, 1);
      INSERT INTO stripe_connections (id, account_id, stripe_user_id, is_primary, stripe_access_token, connected_at, created_at, sender_domain, sender_address, sender_dkim_selector, sender_domain_status)
        VALUES ('c1', 'acct_1', 'acct_s', 1, 'x', 1, 1, 'acme.test', '${OWN}', 'fh1', 'verified');
      INSERT INTO failed_payments (id, account_id, stripe_event_id, stripe_invoice_id, stripe_customer_id, customer_email, amount_cents, currency, decline_category, status, detected_at, stripe_connection_id)
        VALUES ('fp', 'acct_1', 'evt', 'in_1', 'cus_1', 'buyer@example.test', 9900, 'usd', 'soft', 'active', 1, 'c1');
      INSERT INTO recovery_steps (id, account_id, failed_payment_id, step_type, step_number, scheduled_at, attempt_count)
        VALUES ('st', 'acct_1', 'fp', 'email_day1', 1, 1, 0);
    `);
    const sendFrom = async () => {
      const row = await queryRunnableStep(harness.db as never, "acct_1", "st");
      return toEmailContext(row as never).sendFrom;
    };
    expect(await sendFrom()).toBe(OWN);
    for (const status of ["pending", "lost"]) {
      sqlite.prepare("UPDATE stripe_connections SET sender_domain_status = ?").run(status);
      expect(await sendFrom()).toBeNull();
    }
  });
});

describe("/webhooks/ses", () => {
  const event = (detail: Record<string, unknown>) => ({
    id: "ev_1",
    source: "aws.ses",
    detail: { mail: { messageId: "ses_1" }, ...detail },
  });
  const bounce = (bounceType: string) =>
    event({
      eventType: "Bounce",
      bounce: { bounceType, bouncedRecipients: [{ emailAddress: "Gone@example.test" }] },
    });
  const complaint = (complaintFeedbackType?: string) =>
    event({
      eventType: "Complaint",
      complaint: {
        complaintFeedbackType,
        complainedRecipients: [{ emailAddress: "angry@example.test" }],
      },
    });

  async function post(body: unknown, secret: string | null = EVENTS_SECRET, e = env()) {
    const request = new Request("https://foxhoundapp.test/webhooks/ses", {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
      headers: secret === null ? {} : { [SES_EVENTS_HEADER]: secret },
    });
    const context = { get: (k: unknown) => (k === cloudflareContext ? { env: e } : null) };
    return (await action({ request, context, params: {} } as never)) as Response;
  }
  const suppressed = () =>
    sqlite.prepare("SELECT email, reason, account_id AS account FROM email_suppressions").all();

  it("refuses a missing or wrong secret, and any request while the secret is unset", async () => {
    expect((await post(bounce("Permanent"), null)).status).toBe(401);
    expect((await post(bounce("Permanent"), "wrong")).status).toBe(401);
    const unset = env({ SES_EVENTS_SECRET: undefined });
    expect((await post(bounce("Permanent"), "", unset)).status).toBe(503);
    expect((await post("not json")).status).toBe(400);
    expect(suppressed()).toEqual([]);
  });

  it("suppresses a hard bounce and a complaint for the merchant whose mail it was", async () => {
    sqlite.exec(`
      INSERT INTO accounts (id, name, created_at) VALUES ('acct_1', 'Acme', 1);
      INSERT INTO email_sends (id, account_id, status, provider_message_id, created_at) VALUES ('s1', 'acct_1', 'sent', 'ses_1', 1);
    `);
    expect((await post(bounce("Permanent"))).status).toBe(200);
    await post(complaint("abuse"));
    await post(complaint("abuse"));
    expect(suppressed()).toEqual([
      { email: "gone@example.test", reason: "hard_bounce", account: "acct_1" },
      { email: "angry@example.test", reason: "complaint", account: "acct_1" },
    ]);
  });

  it("suppresses nothing for a soft bounce, a not-spam report or another event", async () => {
    for (const body of [
      bounce("Transient"),
      bounce("Undetermined"),
      complaint("not-spam"),
      event({ eventType: "Delivery" }),
    ])
      expect(await (await post(body)).json()).toEqual({ outcome: "ignored" });
    expect(suppressed()).toEqual([]);
  });
});
