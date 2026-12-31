import { beforeEach, describe, expect, it, vi } from "vitest";

const METER = { source: "test", accountId: null };

// The merchant's sample emails reach the prompts as data, a draft copying a sample sends the template,
// and stock phrasing is retried once. The model is stubbed at ~/lib/ai/client.

const harness = vi.hoisted(() => ({
  calls: [] as { system?: unknown; messages: { role: string; content: string }[] }[],
  replies: [] as Record<string, string>[],
}));

vi.mock("~/lib/ai/client", () => ({
  REWRITE: { maxAttempts: 1 },
  askStructured: async (
    _env: unknown,
    _meter: unknown,
    params: { system?: unknown; messages: { role: string; content: string }[] },
  ) => {
    harness.calls.push(params);
    const next = harness.replies.shift();
    if (!next) throw new Error("no stub reply queued");
    return { ok: true, value: next };
  },
}));

const { createInMemoryDb } = await import("./helpers/inmemory-db");
const { addAccount, addConnection, addFailedPayment } = await import("./helpers/seed");
const { applyBrandVoice } = await import("~/lib/settings/apply-sender-voice.server");
const { getPrimaryBrandVoices } = await import("~/lib/settings/queries.server");
const { readVoiceSamples } = await import("~/lib/recovery/voice-samples");
const { buildGenerateEmailInput } = await import("~/lib/engine/execute-step");
const { queryRunnableStep, toEmailContext } = await import("~/lib/cron/due-steps");
const { buildPrompts, generateDunningEmail, passesQualityGate } =
  await import("~/lib/recovery/email-generation");
const { buildWinbackPrompt, generateWinbackEmail } =
  await import("~/lib/recovery/winback-generation");
const { draftDisputeEvidence } = await import("~/lib/disputes/evidence");

const env = { ANTHROPIC_API_KEY: "sk-ant-test" } as unknown as Env;
const UPDATE_URL = "https://foxhoundapp.test/u/tok-123";
const CLEAN = {
  subject: "Your Acme card didn't go through",
  bodyHtml: `<p>Hi Sam, your card didn't go through. <a href="${UPDATE_URL}">You can update it here</a>.</p><p>Thanks, Jo</p>`,
};
const STOCK = {
  subject: "A quick note about your Acme plan",
  bodyHtml: `<p>No hard feelings if you would rather stop. We genuinely value you.</p><p><a href="${UPDATE_URL}">Update your card</a>.</p>`,
};
const SAMPLE = "Hey folks, Jo here. Short one: the roaster's back <on> Friday. Cheers, Jo";

beforeEach(() => {
  harness.calls = [];
  harness.replies = [];
});

describe("sample emails", () => {
  it("saves the pasted emails, leaves them alone when a caller omits them, and clears them when emptied", async () => {
    const { db, sqlite } = createInMemoryDb();
    addAccount(sqlite, { id: "acct_a" });
    addConnection(sqlite, { id: "sc_a", accountId: "acct_a" });

    const saved = await applyBrandVoice(db, "acct_a", {
      connectionId: "sc_a",
      samples: [` ${SAMPLE} `, "", "Second one."],
    });
    expect(saved.ok && saved.state.samples).toEqual([SAMPLE, "Second one."]);

    // The MCP tool names no samples: the four voices change, the samples stay.
    await applyBrandVoice(db, "acct_a", { connectionId: "sc_a", soft: "calm" });
    expect(readVoiceSamples((await getPrimaryBrandVoices(db, "acct_a"))?.samples)).toEqual([
      SAMPLE,
      "Second one.",
    ]);

    await applyBrandVoice(db, "acct_a", { connectionId: "sc_a", samples: ["", "", "", "", ""] });
    expect((await getPrimaryBrandVoices(db, "acct_a"))?.samples).toBeNull();
  });

  it("a save writes only the voices sent, never another from an earlier read", async () => {
    const { db, sqlite } = createInMemoryDb();
    addAccount(sqlite, { id: "acct_a" });
    addConnection(sqlite, { id: "sc_a", accountId: "acct_a" });
    const writes: string[] = [];
    const update = db.update.bind(db);
    vi.spyOn(db, "update").mockImplementation((table) => {
      const builder = update(table);
      const set = builder.set.bind(builder);
      builder.set = (values) => {
        writes.push(...Object.keys(values));
        return set(values);
      };
      return builder;
    });

    await applyBrandVoice(db, "acct_a", { connectionId: "sc_a", soft: "calm" });
    expect(writes).toContain("brandVoiceSoft");
    expect(writes).not.toContain("brandVoice");
    expect(writes).not.toContain("brandVoiceSamples");
  });

  it("reach a payment on any of the account's connections, read from the primary one they are saved on", async () => {
    const { db, sqlite } = createInMemoryDb();
    addAccount(sqlite, { id: "acct_a", liveSendsEnabled: true });
    const connection = { accountId: "acct_a", senderName: "Acme" };
    addConnection(sqlite, {
      ...connection,
      id: "sc_primary",
      brandVoiceSamples: JSON.stringify([SAMPLE]),
    });
    addConnection(sqlite, {
      ...connection,
      id: "sc_second",
      stripeUserId: "acct_1Second",
      livemode: false,
      isPrimary: false,
    });
    addFailedPayment(sqlite, { accountId: "acct_a", stripeConnectionId: "sc_second" });
    sqlite
      .prepare(
        "INSERT INTO recovery_steps (id, account_id, failed_payment_id, step_type, step_number, scheduled_at, attempt_count) VALUES ('step_1', 'acct_a', 'fp_1', 'email_day1', 1, 1000, 0)",
      )
      .run();

    const row = await queryRunnableStep(db as never, "acct_a", "step_1");
    expect(toEmailContext(row!).voiceSamples).toEqual([SAMPLE]);
  });

  it("reaches the recovery and win-back prompts as data, through the production assembly", () => {
    const input = buildGenerateEmailInput(UPDATE_URL, {
      stepType: "soft_1",
      declineCategory: "soft",
      amountCents: 4900,
      currency: "usd",
      merchantName: "Acme",
      voiceSamples: [SAMPLE],
    } as unknown as Parameters<typeof buildGenerateEmailInput>[1]);
    const escaped =
      '<data label="voice_sample">Hey folks, Jo here. Short one: the roaster\'s back &lt;on&gt; Friday. Cheers, Jo</data>';
    expect(buildPrompts(input).system).toContain(`Sample 1: ${escaped}`);
    expect(
      buildWinbackPrompt({
        stepNumber: 1,
        offsetHours: 1,
        customerName: "Sam",
        planName: "Pro",
        cancelReason: null,
        brandVoice: null,
        voiceSamples: [SAMPLE],
        senderName: "Acme",
        resubscribeUrl: "https://foxhoundapp.test/p/tok-456",
      }),
    ).toContain(`Sample 1: ${escaped}`);
  });
});

describe("what a draft was never given", () => {
  const samples = [
    `Hi all, the spring sale ends Friday so grab twenty percent off now. Pay at https://pay.example.com/x. Jo`,
  ];
  const withSamples = {
    merchant: { merchantName: "Acme", voiceSamples: samples },
    stepType: "soft_1",
    declineCategory: "soft",
    amountFormatted: "$49.00",
    updateUrl: UPDATE_URL,
  };

  it("a sample's link, an email address or a copied sentence sends the template", async () => {
    for (const body of [
      `<p>Your card failed. <a href="https://pay.example.com/x">Pay here</a>.</p>`,
      `<p>Your card failed. <a href="${UPDATE_URL}">Update it</a>, or pay at https://pay.example.com/x.</p>`,
      `<p>Your card failed. <a href="${UPDATE_URL}">Update it</a> or write to jo@example.com.</p>`,
      `<p>The spring sale ends Friday so grab twenty percent off now. <a href="${UPDATE_URL}">Update it</a>.</p>`,
    ]) {
      harness.replies.push({ subject: CLEAN.subject, bodyHtml: body });
      await expect(generateDunningEmail(env, withSamples, METER)).rejects.toThrow(/not given/);
    }
  });

  it("the same samples, a draft in its own words with only its own link", async () => {
    harness.replies.push(CLEAN);
    expect(await generateDunningEmail(env, withSamples, METER)).toEqual(CLEAN);
  });
});

describe("stock phrasing", () => {
  const dunning = {
    merchant: { merchantName: "Acme" },
    stepType: "soft_1",
    declineCategory: "soft",
    amountFormatted: "$49.00",
    updateUrl: UPDATE_URL,
  };
  const winback = {
    stepNumber: 1,
    offsetHours: 1,
    customerName: "Sam",
    planName: "Pro",
    cancelReason: null,
    brandVoice: null,
    senderName: "Acme",
    resubscribeUrl: UPDATE_URL,
  };

  it("a draft with stock phrasing is retried once, naming what it used, and the cleaner retry is kept", async () => {
    harness.replies.push(STOCK, CLEAN);
    const copy = await generateDunningEmail(env, dunning, METER);
    expect(harness.calls).toHaveLength(2);
    expect(harness.calls[1].messages[0].content).toContain('"No hard feelings"');
    expect(copy).toEqual(CLEAN);
  });

  it("when the retry is no better, the first draft is sent, not the template", async () => {
    harness.replies.push(STOCK, STOCK);
    const copy = await generateWinbackEmail(env, winback, METER);
    expect(harness.calls).toHaveLength(2);
    expect(copy).toEqual(STOCK);
    expect(passesQualityGate(copy)).toBe(true);
  });

  it("a timing retry that brings stock phrasing back is not kept", async () => {
    harness.replies.push(
      { subject: "Your Acme card failed today", bodyHtml: CLEAN.bodyHtml },
      { subject: "Your Acme card failed", bodyHtml: STOCK.bodyHtml },
    );
    const copy = await generateDunningEmail(env, dunning, METER);
    expect(harness.calls).toHaveLength(2);
    expect(copy).toEqual({ subject: "Your Acme card failed now", bodyHtml: CLEAN.bodyHtml });
  });

  it("a phrase the merchant's own emails use is their voice, not stock", async () => {
    harness.replies.push(STOCK);
    const copy = await generateDunningEmail(
      env,
      {
        ...dunning,
        merchant: {
          merchantName: "Acme",
          voiceSamples: [
            "Hi all, no hard feelings if you skip a month, we genuinely mean it. Cheers, Jo",
          ],
        },
      },
      METER,
    );
    expect(harness.calls).toHaveLength(1);
    expect(copy).toEqual(STOCK);
  });

  it("dispute evidence that reads as machine-written is retried, and the plain retry is what Stripe gets", async () => {
    harness.replies.push(
      {
        uncategorizedText:
          "The customer genuinely had access to the plan, and that's completely fine by us.",
      },
      { uncategorizedText: "The customer used the plan from 3 March." },
    );
    const fields = await draftDisputeEvidence(
      env,
      { productName: "Pro", serviceDate: null, communications: [] },
      METER,
    );
    expect(harness.calls).toHaveLength(2);
    expect(fields.find((f) => f.fieldName === "uncategorized_text")?.fieldValue).toBe(
      "The customer used the plan from 3 March.",
    );
  });
});
