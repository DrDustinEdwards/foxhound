import type Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";

const reached = vi.hoisted(() => ({ dispute: {} as object }));
vi.mock("~/lib/stripe/connection-client", () => ({
  reachConnection: async () => ({ disputes: { retrieve: async () => reached.dispute } }),
}));

import {
  buildStripeEvidencePayload,
  disputeSubmitterAtStripe,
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

it("knows a response Foxhound submitted from one the merchant made in Stripe", async () => {
  const submitter = (submission_count: number, metadata: object) => {
    reached.dispute = { evidence_details: { submission_count }, metadata };
    return disputeSubmitterAtStripe({} as Env, { stripeDisputeId: "dp", connection: {} as never });
  };
  expect(await submitter(1, { submitted_by: "foxhound" })).toBe("foxhound");
  expect(await submitter(1, { order: "7" })).toBe("elsewhere");
  expect(await submitter(0, {})).toBeNull();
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
      files: { create: async () => ({ id: "file_ours" }), retrieve: async () => ({ size: 1 }) },
    } as unknown as Stripe;

    await submitDisputeEvidenceWithClient(stripe, {
      stripeDisputeId: "dp_1",
      evidence: { uncategorized_text: "Foxhound's", service_date: "2026-07-01" },
      files: [
        {
          name: "a.pdf",
          bytes: new Uint8Array([1]),
          contentType: "application/pdf",
          kind: "service_documentation",
        },
      ],
    });

    expect(update).toHaveBeenCalledWith("dp_1", {
      evidence: {
        uncategorized_text: "The merchant's own\n\nFoxhound's",
        service_date: "2026-07-01",
        service_documentation: "file_ours",
      },
      submit: true,
      metadata: { submitted_by: "foxhound" },
    });
  });

  /** A dispute holding `staged`, and what was uploaded and submitted. */
  function disputeHolding(staged: Record<string, string>) {
    const update = vi.fn(async () => ({}));
    const create = vi.fn(async (params: { file: { name: string } }) => ({
      id: `stripe_${params.file.name}`,
    }));
    const stripe = {
      disputes: { retrieve: async () => ({ evidence: staged }), update },
      files: { create, retrieve: async () => ({ size: 1 }) },
    } as unknown as Stripe;
    return { stripe, create, update };
  }
  it("adds its text below what Stripe holds once, and says so when the two are too long", async () => {
    const ours = { uncategorized_text: "Subscription:\nsub_1" };
    const submit = async (theirs: string, evidence: Partial<typeof ours> = ours) => {
      const { stripe, update } = disputeHolding({ uncategorized_text: theirs });
      const result = await submitDisputeEvidenceWithClient(stripe, {
        stripeDisputeId: "dp_1",
        evidence,
      });
      return { result, update };
    };
    const again = await submit("Theirs.\n\nSubscription:\nsub_1");
    expect(again.update).toHaveBeenCalledWith("dp_1", expect.objectContaining({ evidence: {} }));

    const noneOfOurs = await submit("Theirs.", {});
    expect(noneOfOurs.update).toHaveBeenCalledWith(
      "dp_1",
      expect.objectContaining({ evidence: {} }),
    );
    const noneOfTheirs = await submit("");
    expect(noneOfTheirs.update).toHaveBeenCalledWith(
      "dp_1",
      expect.objectContaining({ evidence: ours }),
    );

    const long = await submit("x".repeat(19_990));
    expect(long.update).not.toHaveBeenCalled();
    expect(long.result).toMatchObject({
      ok: false,
      refused: true,
      error: expect.stringContaining("Stripe takes 20,000 at most"),
    });
  });

  const file = (kind: "receipt" | "refund_policy") => ({
    name: kind,
    bytes: new Uint8Array([1]),
    contentType: "application/pdf",
    kind,
  });

  it("sends nothing when two files claim one kind, counting what Stripe holds", async () => {
    for (const [staged, files] of [
      [{ receipt: "a" }, [file("receipt")]],
      [{}, [file("refund_policy"), file("refund_policy")]],
    ] as const) {
      const { stripe, create, update } = disputeHolding(staged);
      const result = await submitDisputeEvidenceWithClient(stripe, {
        stripeDisputeId: "dp_1",
        evidence: {},
        files: [...files],
      });
      expect(result).toMatchObject({
        ok: false,
        error: expect.stringContaining("Stripe takes one"),
      });
      expect(create).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    }
  });

  it("submits nothing when a file does not reach Stripe, and keeps its name out of the log", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const update = vi.fn();
    const stripe = {
      disputes: { retrieve: async () => ({}), update },
      files: {
        create: async () => {
          throw new Error("upload refused");
        },
      },
    } as unknown as Stripe;
    const result = await submitDisputeEvidenceWithClient(stripe, {
      stripeDisputeId: "dp_1",
      evidence: { service_date: "2026-07-01" },
      files: [
        {
          name: "jane-doe-receipt.pdf",
          bytes: new Uint8Array(10),
          contentType: "application/pdf",
          kind: "receipt",
        },
      ],
    });
    expect(result).toEqual({
      ok: false,
      refused: true,
      error: 'Stripe did not take the file marked "Receipt": upload refused',
    });
    expect(update).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalled();
    expect(JSON.stringify(log.mock.calls)).not.toContain("jane-doe-receipt");
    log.mockRestore();
  });

  it.each([
    [1_000_000, false],
    [1_000_001, true],
  ])("adds up its own files and Stripe's (%s bytes in the last)", async (lastSize, over) => {
    const sizes: Record<string, number> = { file_receipt: 2_000_000, file_policy: lastSize };
    const create = vi.fn(async () => ({ id: "file_new" }));
    const update = vi.fn(async () => ({}));
    const stripe = {
      disputes: {
        retrieve: async () => ({
          evidence: { receipt: "file_receipt", refund_policy: "file_policy" },
        }),
        update,
      },
      files: { create, retrieve: async (id: string) => ({ size: sizes[id] }) },
    } as unknown as Stripe;
    // Two uploads of 750,000 bytes: with 3,000,000 at Stripe, exactly the limit.
    const own = (["service_documentation", "uncategorized_file"] as const).map((kind) => ({
      name: kind,
      bytes: new Uint8Array(750_000),
      contentType: "application/pdf",
      kind,
    }));
    const result = await submitDisputeEvidenceWithClient(stripe, {
      stripeDisputeId: "dp_1",
      evidence: {},
      files: own,
    });
    expect(result.ok).toBe(!over);
    expect(create).toHaveBeenCalledTimes(over ? 0 : 2);
    expect(update).toHaveBeenCalledTimes(over ? 0 : 1);
  });

  it.each([
    [400, true],
    [500, false],
    [undefined, false],
  ])("after an update failing with status %s, refused is %s", async (statusCode, refused) => {
    const stripe = {
      disputes: {
        retrieve: async () => ({}),
        update: async () => {
          throw Object.assign(new Error("no"), { statusCode });
        },
      },
    } as unknown as Stripe;
    const result = await submitDisputeEvidenceWithClient(stripe, {
      stripeDisputeId: "dp_1",
      evidence: {},
    });
    expect(result).toEqual({ ok: false, error: "no", refused });
  });
});
