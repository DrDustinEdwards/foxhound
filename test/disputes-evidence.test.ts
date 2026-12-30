import { describe, expect, it, vi } from "vitest";

const prompts = vi.hoisted(() => [] as string[]);
const requests = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock("~/lib/ai/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/ai/client")>()),
  askStructured: async (
    _env: unknown,
    _meter: unknown,
    request: { messages: Array<{ content: string }> },
  ) => {
    prompts.push(request.messages[0]!.content);
    requests.push(request);
    return { ok: true, value: { uncategorizedText: "Summary." } };
  },
}));

import {
  buildEvidenceFacts,
  draftDisputeEvidence,
  hasGroundingFacts,
  withStripeFacts,
  type EvidenceFacts,
} from "~/lib/disputes/evidence";
import { MODEL_RECOVERY_EMAIL } from "~/lib/constants";
import { emptyFieldFills } from "~/lib/disputes/redraft.server";
import { emptyDisputeContext } from "~/lib/disputes/triage";

const METER = { source: "test", accountId: null };

describe("buildEvidenceFacts (grounded only in real records)", () => {
  it("pulls plan name and service date from the resolved failed_payment row", () => {
    const facts = buildEvidenceFacts(
      {
        planName: "Pro Monthly",
        subscriptionStart: new Date("2026-01-15T00:00:00.000Z"),
        detectedAt: new Date("2026-07-01T00:00:00.000Z"),
      },
      [],
    );
    expect(facts.productName).toBe("Pro Monthly");
    expect(facts.serviceDate).toEqual(new Date("2026-01-15T00:00:00.000Z"));
  });

  it("only counts recovery_steps that actually executed, never a scheduled-but-unsent step", () => {
    const facts = buildEvidenceFacts(null, [
      {
        stepType: "email_day1",
        executedAt: null,
        result: null,
        openedAt: null,
        clickedAt: null,
        clickSuspectReason: null,
      },
      {
        stepType: "email_day3",
        executedAt: new Date("2026-07-03T00:00:00.000Z"),
        result: "email_sent",
        openedAt: new Date("2026-07-03T12:00:00.000Z"),
        clickedAt: null,
        clickSuspectReason: null,
      },
    ]);
    expect(facts.communications).toHaveLength(1);
    expect(facts.communications[0].stepType).toBe("email_day3");
  });

  it("lists only mail that went out: no retry, and no email that was skipped, failed or covered by another", () => {
    const step = (stepType: string, result: string | null) => ({
      stepType,
      result,
      executedAt: new Date("2026-07-03T00:00:00.000Z"),
      openedAt: null,
      clickedAt: null,
      clickSuspectReason: null,
    });
    const facts = buildEvidenceFacts(null, [
      step("retry_day2", "retry_succeeded"),
      step("card_update", "card_updated"),
      step("email_day1", "email_skipped_sends_off"),
      step("email_day3", "email_failed"),
      step("email_day7", "email_covered"),
      step("email_listed", "email_covered"),
      step("email_day14", null),
      step("email_day30", "email_sent"),
    ]);
    expect(facts.communications.map((c) => c.stepType)).toEqual(["email_day30"]);
  });

  it("never cites a click flagged suspect (a scanner or the honeypot) as the customer's", () => {
    const sentAt = new Date("2026-07-03T00:00:00.000Z");
    const clickedAt = new Date("2026-07-03T00:00:05.000Z");
    const facts = buildEvidenceFacts(null, [
      {
        stepType: "email_day1",
        executedAt: sentAt,
        result: "email_sent",
        openedAt: null,
        clickedAt,
        clickSuspectReason: "too_fast",
      },
      {
        stepType: "email_day3",
        executedAt: sentAt,
        result: "email_sent",
        openedAt: null,
        clickedAt,
        clickSuspectReason: null,
      },
    ]);
    expect(facts.communications.map((c) => c.clickedAt)).toEqual([null, clickedAt]);
  });
});

describe("draftDisputeEvidence (no fabrication)", () => {
  it("returns the deterministic fields straight from the facts when ANTHROPIC_API_KEY is unset, without throwing", async () => {
    const facts: EvidenceFacts = {
      productName: "Pro Monthly",
      serviceDate: new Date("2026-01-15T00:00:00.000Z"),
      communications: [
        {
          stepType: "email_day1",
          sentAt: new Date("2026-07-01T00:00:00.000Z"),
          openedAt: null,
          clickedAt: new Date("2026-07-02T00:00:00.000Z"),
        },
      ],
    };
    const fields = await draftDisputeEvidence({} as Env, facts, METER);
    expect(fields).toEqual([
      { fieldName: "product_description", fieldValue: "Pro Monthly" },
      { fieldName: "service_date", fieldValue: "2026-01-15" },
      {
        fieldName: "customer_communication",
        fieldValue: "Email (day 1) sent 2026-07-01, clicked 2026-07-02",
      },
    ]);
    expect(fields.some((f) => f.fieldName === "uncategorized_text")).toBe(false);
  });
});

describe("the merchant's product description", () => {
  it("grounds a dispute that matches no recovery", async () => {
    const facts = buildEvidenceFacts(null, [], "Handmade candles, shipped in the US");
    expect(hasGroundingFacts(facts)).toBe(true);
    expect(await draftDisputeEvidence({} as Env, facts, METER)).toEqual([
      { fieldName: "product_description", fieldValue: "Handmade candles, shipped in the US" },
    ]);
  });
});

describe("what the disputed payment bought", () => {
  it("leads the product description, and the merchant's own words follow", async () => {
    const facts = withStripeFacts(
      buildEvidenceFacts(null, [], "Online courses"),
      { ...emptyDisputeContext(), purchase: "Spanish for beginners" },
      "usd",
    );
    expect(await draftDisputeEvidence({} as Env, facts, METER)).toEqual([
      { fieldName: "product_description", fieldValue: "Spanish for beginners\nOnline courses" },
    ]);
  });
});

describe("what Stripe records about the charge", () => {
  it("grounds a dispute with no recovery and no product description, using the charge date", async () => {
    const context = {
      ...emptyDisputeContext("cus_1"),
      serviceDate: new Date("2026-09-01T00:00:00.000Z"),
      priorChargesCount: 3,
      priorChargesTotal: 15_000,
    };
    const facts = withStripeFacts(buildEvidenceFacts(null, []), context, "usd");
    expect(hasGroundingFacts(facts)).toBe(true);
    expect(facts.stripe).toMatchObject({ priorChargesCount: 3, priorChargesTotalCents: 15_000 });
    expect(await draftDisputeEvidence({} as Env, facts, METER)).toEqual([
      { fieldName: "service_date", fieldValue: "2026-09-01" },
    ]);
  });

  it("keeps a recovery's service date over the charge date", () => {
    const facts = withStripeFacts(
      buildEvidenceFacts(
        {
          planName: null,
          subscriptionStart: new Date("2026-01-15T00:00:00.000Z"),
          detectedAt: new Date(),
        },
        [],
      ),
      { ...emptyDisputeContext(), serviceDate: new Date("2026-09-01T00:00:00.000Z") },
      "usd",
    );
    expect(facts.serviceDate).toEqual(new Date("2026-01-15T00:00:00.000Z"));
  });

  it("an unreadable charge adds nothing to ground", () => {
    expect(
      hasGroundingFacts(
        withStripeFacts(buildEvidenceFacts(null, []), emptyDisputeContext(), "usd"),
      ),
    ).toBe(false);
  });
});

describe("Draft response fills only empty fields", () => {
  it("never replaces what the merchant wrote", () => {
    const drafted = [
      { fieldName: "uncategorized_text", fieldValue: "Drafted summary." },
      { fieldName: "service_date", fieldValue: "2026-09-01" },
      { fieldName: "customer_name", fieldValue: "   " },
    ];
    expect(
      emptyFieldFills(drafted, [
        { fieldName: "uncategorized_text", fieldValue: "My own words." },
        { fieldName: "service_date", fieldValue: "" },
      ]),
    ).toEqual([{ fieldName: "service_date", fieldValue: "2026-09-01" }]);
    expect(
      emptyFieldFills(drafted, [{ fieldName: "uncategorized_text", fieldValue: null }]),
    ).toEqual([
      { fieldName: "uncategorized_text", fieldValue: "Drafted summary." },
      { fieldName: "service_date", fieldValue: "2026-09-01" },
    ]);
  });
});

describe("the earlier payments the draft is told about", () => {
  it.each([
    [2, "in USD, not counting any disputed or refunded in full: 2, totaling $90"],
    [0, "in USD, not counting any disputed or refunded in full: none"],
    [null, "Earlier payments by this customer: could not be read."],
  ])("a count of %s", async (priorChargesCount, line) => {
    const context = {
      ...emptyDisputeContext("cus_1"),
      serviceDate: new Date("2026-09-01T00:00:00.000Z"),
      priorChargesCount,
      priorChargesTotal: priorChargesCount && 9_000,
    };
    prompts.length = 0;
    await draftDisputeEvidence(
      { ANTHROPIC_API_KEY: "test" } as Env,
      withStripeFacts(buildEvidenceFacts(null, []), context, "usd"),
      METER,
    );
    expect(prompts[0]).toContain(line);
  });
});

describe("the date the draft is told about", () => {
  it("is a service date, never passed off as when the subscription started", async () => {
    const context = {
      ...emptyDisputeContext("cus_1"),
      serviceDate: new Date("2026-09-01T00:00:00.000Z"),
    };
    const env = { ANTHROPIC_API_KEY: "test" } as Env;
    prompts.length = 0;
    await draftDisputeEvidence(
      env,
      withStripeFacts(buildEvidenceFacts(null, []), context, "usd"),
      METER,
    );
    expect(prompts[0]).toContain("Service date: 2026-09-01");
    expect(prompts[0]).not.toContain("ubscription start");
    // The recovery model refuses a thinking setting, and thinking counts toward max_tokens.
    expect(requests.at(-1)).toMatchObject({ model: MODEL_RECOVERY_EMAIL, max_tokens: 4000 });
    expect(requests.at(-1)).not.toHaveProperty("thinking");

    const withSub = {
      ...context,
      subscriptionJson: { status: "active", start_date: "2026-01-01", canceled_at: null },
    };
    prompts.length = 0;
    await draftDisputeEvidence(
      env,
      withStripeFacts(buildEvidenceFacts(null, []), withSub as never, "usd"),
      METER,
    );
    expect(prompts[0]).toContain("Service date: 2026-09-01");
    expect(prompts[0]).toContain(
      "Subscription this payment was for: status active, started 2026-01-01",
    );
  });
});
