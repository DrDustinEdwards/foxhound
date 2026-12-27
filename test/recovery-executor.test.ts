import { oauthConnection } from "./helpers/connection";
import type Stripe from "stripe";
import { describe, expect, it } from "vitest";

import { buildEngagementUrls } from "~/lib/engine/engagement-urls";
import { SEND_MAX_ATTEMPTS } from "~/lib/constants";
import { executeEmailStep, type EmailStepContext } from "~/lib/engine/execute-step";
import {
  executeRetryStep,
  payInvoiceWithClient,
  retryIdempotencyKey,
  type RetryStepContext,
} from "~/lib/engine/retry-step";
import { verifyEngagementToken } from "~/lib/engagement/token";
import type { RetryReconciliationInput } from "~/lib/recovery/record-recovery";

const env = {
  ENCRYPTION_KEY: "a".repeat(64),
  BETTER_AUTH_URL: "https://foxhound.example",
} as unknown as Env;

function retryCtx(overrides: Partial<RetryStepContext> = {}): RetryStepContext {
  return {
    stepId: "step_r",
    failedPaymentId: "fp_1",
    accountId: "acc_1",
    invoiceId: "in_1",
    amountCents: 4200,
    currency: "usd",
    connection: oauthConnection("iv:cipher"),
    declineCategory: "soft",
    ...overrides,
  };
}

function emailCtx(overrides: Partial<EmailStepContext> = {}): EmailStepContext {
  return {
    stepId: "step_e",
    accountId: "acc_1",
    failedPaymentId: "fp_1",
    stepType: "email_day1",
    attemptCount: 0,
    declineCategory: "soft",
    liveSendsEnabled: true,
    customerEmail: "customer@example.com",
    amountCents: 4200,
    currency: "usd",
    merchantName: "Acme",
    senderName: "Acme",
    voiceDescription: null,
    cached: { customBody: null, cachedSubject: "Subject", cachedBodyHtml: "<p>Body</p>" },
    ...overrides,
  };
}

describe("retry executor: live charge seam", () => {
  it("passes the retry idempotency key so Stripe refuses a second charge", async () => {
    const calls: { id: string; options: unknown }[] = [];
    const stripe = {
      invoices: {
        retrieve: async () => ({ status: "open", next_payment_attempt: null }),
        pay: async (id: string, _params: unknown, options: { idempotencyKey?: string }) => {
          calls.push({ id, options });
          return { status: "paid" };
        },
      },
    } as unknown as Stripe;
    const attempt = await payInvoiceWithClient(stripe, retryCtx());
    expect(attempt).toEqual({ invoiceStatus: "paid" });
    expect((calls[0].options as { idempotencyKey: string }).idempotencyKey).toBe(
      retryIdempotencyKey("step_r"),
    );
  });

  it("classifies a thrown Stripe error as a threw attempt", async () => {
    const stripe = {
      invoices: {
        retrieve: async () => ({ status: "open", next_payment_attempt: null }),
        pay: async () => {
          throw { type: "StripeCardError" };
        },
      },
    } as unknown as Stripe;
    const attempt = await payInvoiceWithClient(stripe, retryCtx());
    expect(attempt.threw).toBe(true);
  });
});

describe("retry executor: orchestration + exactly-once", () => {
  it("calls the reconciliation seam only when the charge lands", async () => {
    const recorded: RetryReconciliationInput[] = [];
    const patches: unknown[] = [];
    const res = await executeRetryStep({} as Env, retryCtx(), {
      payInvoice: async () => ({ invoiceStatus: "paid" }),
      persistPatch: async (_env, _id, patch) => {
        patches.push(patch);
        return true;
      },
      reconcileRecovery: async (_env, input) => {
        recorded.push(input);
        return true;
      },
    });
    expect(res).toEqual({
      action: "retry",
      executed: true,
      recovered: true,
      retryResult: "retry_succeeded",
    });
    expect(patches).toMatchObject([{ result: "retry_succeeded", executedAt: expect.any(Date) }]);
    expect(recorded).toHaveLength(1);
    expect(recorded[0].stepId).toBe("step_r");
    expect(recorded[0].failedPaymentId).toBe("fp_1");
  });

  it("baseline-free: a failed retry never calls reconciliation", async () => {
    const recorded: RetryReconciliationInput[] = [];
    const res = await executeRetryStep({} as Env, retryCtx(), {
      payInvoice: async () => ({ invoiceStatus: "open" }),
      persistPatch: async () => true,
      reconcileRecovery: async (_env, input) => {
        recorded.push(input);
        return true;
      },
    });
    expect(res.recovered).toBe(false);
    expect(recorded).toHaveLength(0);
  });
});

describe("email executor: tracking wires a click to attribution", () => {
  it("the CTA is a click-tracked card-update link (click = email_engaged signal)", async () => {
    const urls = await buildEngagementUrls(env, emailCtx(), "https://foxhound.example");
    expect(urls.clickTrackedUpdateUrl).toContain("/e/c/");
    expect(urls.openUrl).toContain("/e/o/");
    const clickToken = urls.clickTrackedUpdateUrl.split("/e/c/")[1];
    const payload = await verifyEngagementToken(env, clickToken);
    expect(payload?.kind).toBe("click");
    expect(payload?.stepId).toBe("step_e");
    expect(payload?.url).toContain("/p/");
    const openToken = urls.openUrl.split("/e/o/")[1];
    expect((await verifyEngagementToken(env, openToken))?.kind).toBe("open");
  });
});

describe("email executor: orchestration + failure isolation", () => {
  it("a cached-content send marks the step sent and persists once", async () => {
    const patches: unknown[] = [];
    const { clickTrackedUpdateUrl } = await buildEngagementUrls(
      env,
      emailCtx(),
      "https://foxhound.example",
    );
    const cachedBodyHtml = `<p>Body <a href="${clickTrackedUpdateUrl}">Update</a></p>`;
    const res = await executeEmailStep(
      env,
      emailCtx({ cached: { customBody: null, cachedSubject: "Subject", cachedBodyHtml } }),
      {
        send: async () => ({
          status: "sent",
          providerMessageId: "p1",
          error: null,
          retryable: false,
        }),
        persistPatch: async (_env, _id, patch) => {
          patches.push(patch);
        },
      },
    );
    expect(res).toEqual({
      action: "email",
      sent: true,
      result: "email_sent",
      usedTemplate: false,
      templateReason: null,
      suppressed: false,
      coveredStepIds: [],
    });
    expect(patches).toMatchObject([
      { result: "email_sent", executedAt: expect.any(Date), nextRetryAt: null, attemptCount: 1 },
    ]);
  });

  it.each([
    ["backs off on the first attempt", 0, null, expect.any(Date)],
    ["goes terminal on the last", SEND_MAX_ATTEMPTS - 1, "email_failed", null],
  ])("a send failure never throws: it %s", async (_label, attemptCount, result, nextRetryAt) => {
    const patches: unknown[] = [];
    const res = await executeEmailStep(env, emailCtx({ attemptCount }), {
      send: async () => {
        throw new Error("EMAIL binding is not configured");
      },
      persistPatch: async (_env, _id, patch) => {
        patches.push(patch);
      },
    });
    expect(res.sent).toBe(false);
    expect(patches).toMatchObject([{ result, nextRetryAt }]);
  });
});

describe("email executor: the merchant's own card page", () => {
  const page = "https://acme.example/billing";
  const run = async (over: Partial<EmailStepContext>, generate?: (url: string) => string) => {
    const sent: string[] = [];
    await executeEmailStep(env, emailCtx(over), {
      generate: async (_env, url) => ({ subject: "Quick note", bodyHtml: generate?.(url) ?? "" }),
      send: async (_env, job) => {
        sent.push((job as { bodyHtml: string }).bodyHtml);
        return { status: "sent" } as never;
      },
      persistPatch: async () => {},
    });
    return sent[0];
  };
  const opens = async (body: string) => {
    const [, token] = /\/e\/c\/([^"]+)"/.exec(body) ?? [];
    return verifyEngagementToken(env, token);
  };
  const none = { customBody: null, cachedSubject: null, cachedBodyHtml: null };

  it("is where the email's tracked link goes, so a click is still this step's", async () => {
    const link = (url: string) => `<p>Hi,</p><p><a href="${url}">Update your card</a></p>`;
    expect(await opens(await run({ updatePageUrl: page, cached: none }, link))).toMatchObject({
      kind: "click",
      stepId: "step_e",
      url: page,
    });
  });

  it("a retry reuses copy that links the page, and replaces copy that links an address set before", async () => {
    const minted = async (updatePageUrl: string) => {
      const urls = await buildEngagementUrls(env, emailCtx({ updatePageUrl }), env.BETTER_AUTH_URL);
      return `<p>Stored copy.</p><p><a href="${urls.clickTrackedUpdateUrl}">Update</a></p>`;
    };
    const cachedWith = async (url: string) => ({
      customBody: null,
      cachedSubject: "Subject",
      cachedBodyHtml: await minted(url),
    });
    const same = await run({ updatePageUrl: page, cached: await cachedWith(page) });
    expect(same).toContain("Stored copy.");
    const old = await run({
      updatePageUrl: page,
      cached: await cachedWith("https://old.example/billing"),
    });
    expect(old).not.toContain("Stored copy.");
    expect((await opens(old))?.url).toBe(page);
  });
});
