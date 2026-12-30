import { BUSINESS_ADDRESS as ADDRESS } from "@dustinedwards/site-runtime/business";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { addAccount, addConnection, addFailedPayment } from "./helpers/seed";
import { createInMemoryDb } from "./helpers/inmemory-db";

interface SentMessage {
  from: { email: string; name: string };
  to: string;
  subject: string;
  html: string;
  text?: string;
  headers?: Record<string, string>;
}

const harness = vi.hoisted(() => ({
  db: null as unknown,
  sent: [] as SentMessage[],
  slack: [] as string[],
}));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

vi.mock("~/lib/notify/slack.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/notify/slack.server")>()),
  resolveSlackTarget: async () => ({ status: "ready", webhookUrl: "https://hooks.slack.com/x" }),
  loadSlackCustomer: async () => ({ customerEmail: "jane@example.com", customerName: "Jane" }),
  postToSlack: async (_url: string, event: { type: string }) => {
    harness.slack.push(event.type);
    return { status: "posted" };
  },
}));

const schema = await import("~/db/schema");
const { resolveDisputedRecovery } = await import("~/lib/webhooks/lookups");
const { TEMPLATE_LABEL_RESEND } = await import("~/lib/recovery/manual-action-batches.server");
const { KIND_PAYMENT } = await import("~/lib/recovery/payment-kind");
const { planRecoverySteps } = await import("~/lib/recovery/schedule");
const { buildTemplateEmail } = await import("~/lib/recovery/email-template");
const { processEmailJob } = await import("~/lib/email/dispatch");
const { executeEmailStep, buildRecoveryEmailJob, TEMPLATE_LABEL_FALLBACK } =
  await import("~/lib/engine/execute-step");
const { buildEngagementUrls } = await import("~/lib/engine/engagement-urls");
const { findBrandVoiceViolations } = await import("~/lib/recovery/email-generation");
const { queryDueRecoverySteps, toEmailContext } = await import("~/lib/cron/due-steps");

type EmailStepContext = import("~/lib/engine/execute-step").EmailStepContext;
type EmailJob = import("~/lib/email/types").EmailJob;
type EmailCopy = import("~/lib/recovery/email-generation").EmailCopy;

const BASE = "https://foxhoundapp.test";
const ACCOUNT = "acct_steps";
const T0 = new Date("2026-07-01T00:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const STEPS = ["email_day1", "email_day30"] as const;

const env = {
  ENCRYPTION_KEY: "ab".repeat(32),
  BETTER_AUTH_URL: BASE,
  EMAIL: {
    send: async (m: SentMessage) => {
      harness.sent.push(m);
      return { id: "msg_1" };
    },
  },
} as unknown as Env;

function ctx(over: Partial<EmailStepContext> = {}): EmailStepContext {
  return {
    stepId: "step_1",
    accountId: ACCOUNT,
    failedPaymentId: "fp_1",
    stepType: "email_day1",
    attemptCount: 0,
    declineCategory: "expired",
    liveSendsEnabled: true,
    customerEmail: "jane@example.com",
    customerName: "Jane Buyer",
    amountCents: 4900,
    currency: "usd",
    merchantName: "Teamflow",
    senderName: "Teamflow",
    voiceDescription: null,
    cached: { customBody: null, cachedSubject: null, cachedBodyHtml: null },
    ...over,
  };
}

async function runStep(over: Partial<EmailStepContext>, write?: (url: string) => EmailCopy) {
  const jobs: EmailJob[] = [];
  let minted = "";
  const result = await executeEmailStep(env, ctx(over), {
    generate: async (_e, updateUrl) => {
      minted = updateUrl;
      if (!write) throw new Error("anthropic 503");
      return write(updateUrl);
    },
    send: async (_e, job) => {
      jobs.push(job);
      return { status: "sent", providerMessageId: "m", error: null, retryable: false };
    },
    persistPatch: async () => {},
  });
  return { result, jobs, minted };
}

describe("the executor sends the step's template when generation cannot be used", () => {
  for (const stepType of STEPS) {
    it(`${stepType}: a generation failure sends the template with the amount and the update link`, async () => {
      const { result, jobs, minted } = await runStep({ stepType });
      expect(result.usedTemplate).toBe(true);
      expect(result.templateReason).toBe("generation_failed");
      expect(jobs).toHaveLength(1);
      expect(jobs[0].bodyHtml).toContain("$49.00");
      expect(jobs[0].bodyHtml).toContain(minted);
    });
  }

  it("copy that loses the update link falls back to the template", async () => {
    const { result, jobs, minted } = await runStep({ stepType: "email_day3" }, () => ({
      subject: "Card problem",
      bodyHtml: "<p>Please update your card.</p>",
    }));
    expect(result.templateReason).toBe("missing_update_link");
    expect(jobs[0].bodyHtml).toContain(minted);
  });

  it("a generation failure keeps the merchant's custom body", async () => {
    const { clickTrackedUpdateUrl } = await buildEngagementUrls(env, ctx(), BASE);
    const customBody = `<p>Merchant wrote this. <a href="${clickTrackedUpdateUrl}">Update</a></p>`;
    const { jobs } = await runStep({
      cached: { customBody, cachedSubject: null, cachedBodyHtml: null },
    });
    expect(jobs[0].bodyHtml).toContain("Merchant wrote this.");
  });

  it("good generated copy is sent as generated, not replaced by the template", async () => {
    const { result, jobs } = await runStep({ stepType: "email_day3" }, (url) => ({
      subject: "Card trouble",
      bodyHtml: `<p>Hi Jane, the card did not work. <a href="${url}">Update it here</a>.</p>`,
    }));
    expect(result.usedTemplate).toBe(false);
    expect(jobs[0].subject).toBe("Card trouble");
  });
});

describe("cached copy must carry a valid update link for its own step and payment", () => {
  /** The href values of a body, so a test reads links, not loose substrings. */
  const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** A click link minted for `c` at an EARLIER moment, as a prior attempt would
   *  have minted it, so it differs from this attempt's link. */
  async function earlierLink(c: EmailStepContext): Promise<string> {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 9, 1));
    const urls = await buildEngagementUrls(env, c, BASE);
    // This attempt runs four days later unless a test moves the clock again.
    clock.mockReturnValue(Date.UTC(2026, 9, 5));
    return urls.clickTrackedUpdateUrl;
  }

  const cachedWith = (link: string) => ({
    customBody: null,
    cachedSubject: "Cached subject",
    cachedBodyHtml: `<p>Cached body. <a href="${link}">Update</a></p>`,
  });

  it("sends cached copy carrying the link an earlier attempt minted for this step", async () => {
    const earlier = await earlierLink(ctx());
    // What THIS attempt mints is a different string, so only the verified path can accept it.
    const fresh = (await buildEngagementUrls(env, ctx(), BASE)).clickTrackedUpdateUrl;
    const { result, jobs } = await runStep({ attemptCount: 1, cached: cachedWith(earlier) });
    expect(earlier).not.toBe(fresh);
    expect(result.usedTemplate).toBe(false);
    expect(jobs[0].subject).toBe("Cached subject");
    expect(hrefs(jobs[0].bodyHtml)).toContain(earlier);
  });

  it.each([
    ["another step", { stepId: "step_other" }],
    ["another payment's card page", { failedPaymentId: "fp_other" }],
  ])("replaces cached copy whose link belongs to %s", async (_name, other) => {
    const link = await earlierLink(ctx(other));
    const { result, jobs } = await runStep({ cached: cachedWith(link) });
    expect(result.usedTemplate).toBe(true);
    expect(hrefs(jobs[0].bodyHtml)).not.toContain(link);
  });
});

const VIOLATIONS: { name: string; copy: EmailCopy; expect: string }[] = [
  {
    name: "em_dash in body",
    copy: { subject: "Payment issue", bodyHtml: "<p>Your card failed — please update it.</p>" },
    expect: "em_dash",
  },
  {
    name: "en_dash in subject",
    copy: { subject: "Payment – action needed", bodyHtml: "<p>Please update your card.</p>" },
    expect: "em_dash",
  },
  {
    name: "timing_leak, day N",
    copy: { subject: "Payment issue", bodyHtml: "<p>This is your day 3 reminder.</p>" },
    expect: "timing_leak",
  },
  {
    name: "timing_leak, hours ago",
    copy: { subject: "Payment issue", bodyHtml: "<p>Your payment failed 72 hours ago.</p>" },
    expect: "timing_leak",
  },
  {
    name: "timing_leak, since N days",
    copy: { subject: "Payment issue", bodyHtml: "<p>It has been failing since 3 days.</p>" },
    expect: "timing_leak",
  },
  {
    name: "empty subject",
    copy: { subject: "   ", bodyHtml: "<p>Please update your card.</p>" },
    expect: "empty",
  },
  { name: "empty body", copy: { subject: "Payment issue", bodyHtml: "" }, expect: "empty" },
];

describe("the brand-voice gate is wired into the send path", () => {
  it.each(VIOLATIONS)("replaces violating copy with the template: $name", async (v) => {
    expect(findBrandVoiceViolations(v.copy)).toContain(v.expect);
    const { result, jobs } = await runStep({}, () => v.copy);
    expect(result.usedTemplate).toBe(true);
    expect(result.templateReason).toBe("quality_gate");
    expect(jobs[0].template).toBe(TEMPLATE_LABEL_FALLBACK);
    expect(jobs[0].bodyHtml).not.toContain("—");
    expect(jobs[0].bodyHtml).not.toContain("day 3");
  });

  it("polices the model, not the merchant: the template subject replaces a violating generated one beside the merchant's body", async () => {
    const { clickTrackedUpdateUrl } = await buildEngagementUrls(env, ctx(), BASE);
    const { result, jobs } = await runStep(
      {
        cached: {
          customBody: `<p>Merchant body. <a href="${clickTrackedUpdateUrl}">Update</a></p>`,
          cachedSubject: null,
          cachedBodyHtml: null,
        },
      },
      () => ({ subject: "Your day 3 reminder", bodyHtml: "<p>Generated body.</p>" }),
    );
    expect(result.templateReason).toBe("quality_gate");
    expect(jobs[0].bodyHtml).toContain("Merchant body.");
    expect(jobs[0].subject).not.toContain("day 3");
  });
});

describe("a due step sends through the real dispatch", () => {
  let sqlite: ReturnType<typeof createInMemoryDb>["sqlite"];

  beforeEach(() => {
    const made = createInMemoryDb();
    sqlite = made.sqlite;
    harness.db = made.db;
    harness.sent = [];
    harness.slack = [];
    addAccount(sqlite, { id: ACCOUNT, name: "Teamflow Inc", liveSendsEnabled: true });
    addConnection(sqlite, { accountId: ACCOUNT, senderName: "Teamflow" });
  });

  async function seedPayment(customerName: string | null) {
    const db = harness.db as ReturnType<typeof createInMemoryDb>["db"];
    addFailedPayment(sqlite, {
      accountId: ACCOUNT,
      stripeConnectionId: `conn_${ACCOUNT}`,
      customerEmail: "jane@example.com",
      customerName,
      amountCents: 4900,
      declineCategory: "expired",
      detectedAt: T0,
    });
    const planned = planRecoverySteps({
      failedPaymentId: "fp_1",
      accountId: ACCOUNT,
      declineCategory: "expired",
      detectedAt: T0,
    });
    for (const [i, step] of planned.entries()) {
      await db.insert(schema.recoverySteps).values({ id: `step_${i + 1}`, ...step });
    }
  }

  it("a missing customer name greets 'there', read through the tick's own query", async () => {
    await seedPayment(null);
    const row = (await queryDueRecoverySteps(env, new Date(T0.getTime() + 720 * HOUR))).find(
      (r) => r.stepType === "email_day30",
    );
    expect(row?.customerName).toBeNull();
    await executeEmailStep(env, toEmailContext(row!), {
      generate: async () => {
        throw new Error("anthropic 503");
      },
    });
    expect(harness.sent[0].text).toContain("Hi there,");
  });

  it("a suppressed customer is refused as 'suppressed', with nothing sent", async () => {
    await seedPayment("Jane Buyer");
    const db = harness.db as ReturnType<typeof createInMemoryDb>["db"];
    await db.insert(schema.emailSuppressions).values({
      email: "jane@example.com",
      token: "tok_1",
      suppressedAt: T0,
      reason: "unsubscribe",
    });
    const job = buildRecoveryEmailJob(
      ctx(),
      buildTemplateEmail({
        stepType: "email_day1",
        declineCategory: "expired",
        merchantName: "Teamflow",
        senderName: "Teamflow",
        customerName: "Jane Buyer",
        amountFormatted: "$49.00",
        updateUrl: `${BASE}/e/c/EXAMPLE-NOT-A-TOKEN`,
      }),
      {
        unsubscribeToken: "unsub_tok",
        physicalAddress: ADDRESS,
        openUrl: `${BASE}/e/o/EXAMPLE-NOT-A-TOKEN`,
        honeypotUrl: `${BASE}/e/h/EXAMPLE-NOT-A-TOKEN`,
      },
    );
    const r = await processEmailJob(env, job);
    expect(r.status).toBe("suppressed");
    expect(harness.sent).toHaveLength(0);
  });

  it("a dispute's email log is what the send log says was sent, whatever the steps say", async () => {
    await seedPayment("Jane Buyer");
    const db = harness.db as ReturnType<typeof createInMemoryDb>["db"];
    await db
      .update(schema.failedPayments)
      .set({ kind: KIND_PAYMENT, processorPaymentId: "pi_1", stripeInvoiceId: "pi_1" });
    const rows = await queryDueRecoverySteps(env, new Date(T0.getTime() + 720 * HOUR));
    const run = async (stepType: string) => {
      const row = rows.find((r) => r.stepType === stepType)!;
      await executeEmailStep(env, toEmailContext(row), {
        generate: async () => {
          throw new Error("anthropic 503");
        },
      });
      return row.stepId;
    };
    const sentStep = await run("email_day1");
    await db.insert(schema.emailSends).values([
      // The step below finds its claim taken by a run that never came back.
      {
        accountId: ACCOUNT,
        status: "pending",
        idempotencyKey: `${rows.find((r) => r.stepType === "email_day3")!.stepId}:0`,
        createdAt: T0,
      },
      {
        accountId: ACCOUNT,
        recoveryStepId: sentStep,
        template: TEMPLATE_LABEL_RESEND,
        status: "sent",
        sentAt: new Date("2099-01-01T00:00:00.000Z"),
        createdAt: T0,
      },
    ]);
    await run("email_day3");
    await db.insert(schema.emailSuppressions).values({
      email: "jane@example.com",
      token: "tok_1",
      suppressedAt: T0,
      reason: "unsubscribe",
    });
    const suppressedStep = await run("email_day30");

    // The suppressed step still reads as sent, and only the first email left.
    const [stored] = await db
      .select({ result: schema.recoverySteps.result })
      .from(schema.recoverySteps)
      .where(eq(schema.recoverySteps.id, suppressedStep));
    expect(stored.result).toBe("email_sent");
    expect(harness.sent).toHaveLength(1);
    expect(harness.slack).toEqual(["email_sent"]);

    const linked = await resolveDisputedRecovery(env, ACCOUNT, `conn_${ACCOUNT}`, "pi_1");
    expect(linked?.emails.map((email) => email.stepType)).toEqual(["email_day1", "email_resend"]);
  });

  it("customer emails off: the step is skipped, with no copy written and nothing sent", async () => {
    await seedPayment("Jane Buyer");
    const db = harness.db as ReturnType<typeof createInMemoryDb>["db"];
    await db.update(schema.accounts).set({ liveSendsEnabled: false, recoveryStartedAt: T0 });
    const row = (await queryDueRecoverySteps(env, new Date(T0.getTime() + 24 * HOUR))).find(
      (r) => r.stepType === "email_day1",
    );
    expect(row?.liveSendsEnabled).toBe(false);
    let generated = 0;
    const result = await executeEmailStep(env, toEmailContext(row!), {
      generate: async () => {
        generated += 1;
        throw new Error("never called");
      },
    });
    expect(result).toMatchObject({ sent: false, result: "email_skipped_sends_off" });
    expect(generated).toBe(0);
    expect(harness.sent).toHaveLength(0);
    const [stored] = await db
      .select({ result: schema.recoverySteps.result, executedAt: schema.recoverySteps.executedAt })
      .from(schema.recoverySteps)
      .where(eq(schema.recoverySteps.id, row!.stepId));
    expect(stored.result).toBe("email_skipped_sends_off");
    expect(stored.executedAt).not.toBeNull();
  });
});
