import type Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";

import {
  buildStripeEvidencePayload,
  submitDisputeEvidenceWithClient,
} from "~/lib/disputes/submission";

describe("buildStripeEvidencePayload", () => {
  it("drops blank values so an empty edit never overwrites with nothing", () => {
    const payload = buildStripeEvidencePayload([
      { fieldName: "product_description", fieldValue: "   " },
      { fieldName: "service_date", fieldValue: "2026-07-01" },
    ]);
    expect(payload).toEqual({ service_date: "2026-07-01" });
  });

  it("sends the email log and the subscription as text, because Stripe takes customer_communication only as a file", () => {
    expect(
      buildStripeEvidencePayload([
        { fieldName: "customer_communication", fieldValue: "Email (day 1) sent 2026-07-01" },
        { fieldName: "subscription_information", fieldValue: "Subscription sub_1 status active." },
        { fieldName: "uncategorized_text", fieldValue: "Summary." },
        { fieldName: "receipt", fieldValue: "file_1", fromStripe: true },
        { fieldName: "customer_name", fieldValue: "From Stripe", fromStripe: true },
      ]),
    ).toEqual({
      uncategorized_text:
        "Summary.\n\nEmails sent to the customer about this payment:\nEmail (day 1) sent 2026-07-01\n\nSubscription:\nSubscription sub_1 status active.",
    });
  });
});

describe("submitDisputeEvidenceWithClient", () => {
  it("never replaces what the dispute holds at Stripe, even evidence added after the last webhook", async () => {
    const update = vi.fn(async () => ({}));
    const stripe = {
      disputes: {
        retrieve: async () => ({
          evidence: { uncategorized_text: "The merchant's own", receipt: "file_theirs" },
        }),
        update,
      },
      files: { create: async () => ({ id: "file_ours" }) },
    } as unknown as Stripe;

    await submitDisputeEvidenceWithClient(stripe, {
      stripeDisputeId: "dp_1",
      evidence: { uncategorized_text: "Foxhound's", service_date: "2026-07-01" },
      files: [
        { name: "a.pdf", bytes: new Uint8Array([1]), contentType: "application/pdf", slot: 0 },
      ],
    });

    expect(update).toHaveBeenCalledWith("dp_1", {
      evidence: { service_date: "2026-07-01", service_documentation: "file_ours" },
      submit: true,
    });
  });

  it("classifies a thrown Stripe error as a clean failure, never an unhandled throw", async () => {
    const stripe = {
      disputes: {
        retrieve: async () => ({}),
        update: async () => {
          throw new Error("evidence character limit exceeded");
        },
      },
    } as unknown as Stripe;

    const result = await submitDisputeEvidenceWithClient(stripe, {
      stripeDisputeId: "dp_1",
      evidence: {},
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("evidence character limit exceeded");
  });

  it("keeps a failed evidence file's name out of the log", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const stripe = {
      files: {
        create: async () => {
          throw new Error("upload refused");
        },
      },
      disputes: { retrieve: async () => ({}), update: async () => ({}) },
    } as unknown as Stripe;

    await submitDisputeEvidenceWithClient(stripe, {
      stripeDisputeId: "dp_1",
      evidence: {},
      files: [
        {
          name: "jane-doe-receipt.pdf",
          bytes: new Uint8Array([1]),
          contentType: "application/pdf",
          slot: 0,
        },
      ],
    });

    expect(log).toHaveBeenCalled();
    expect(JSON.stringify(log.mock.calls)).not.toContain("jane-doe-receipt");
    log.mockRestore();
  });
});
