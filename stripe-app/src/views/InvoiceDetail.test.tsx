import { getMockContextProps, render } from "@stripe/ui-extension-sdk/testing";
import { Banner, Box, Button, ContextView, Link } from "@stripe/ui-extension-sdk/ui";
import { useState } from "react";

import { Fetched } from "../components/Fetched";
import {
  bannerWords,
  button,
  linked,
  mockBackend,
  recovery,
  settle,
  signInView,
  unlinked,
} from "../test-helpers";
import InvoiceDetail from "./InvoiceDetail";

const props = getMockContextProps({
  environment: { objectContext: { id: "in_1", object: "invoice" } },
  userContext: { locale: "en-US" },
});

async function shown(replies: Parameters<typeof mockBackend>[0]) {
  const calls = mockBackend(replies);
  const { wrapper, update } = render(<InvoiceDetail {...props} />);
  await settle(update);
  return { view: wrapper.find(ContextView)!, calls, wrapper };
}

describe("the invoice panel", () => {
  it("asks about this invoice, and shows where its recovery stands", async () => {
    const { view, calls, wrapper } = await shown({
      status: [{ body: linked }],
      invoice: [{ body: { recovery } }],
    });
    expect(calls[1]).toMatchObject({ path: "invoice", body: { object_id: "in_1" } });
    expect(view).toContainText("$25.00 failed on Nov 20, 2026: Active");
    expect(view).toContainText("1 step of 3 sent; next on Nov 22, 2026");
    expect(view).toContainText("Nov 20, 2026Card retryDeclined");
    expect(view).toContainText("Nov 21, 2026EmailOpened");
    expect(view).toContainText("Nov 22, 2026Card retryScheduled");
    expect(wrapper.find(Link)!.props.href).toBe("https://foxhoundapp.com/recovery/payments/fp_1");
  });

  it("says when it was recovered, when it has nothing left to send, and when it never failed", async () => {
    const won = await shown({
      status: [{ body: linked }],
      invoice: [
        {
          body: {
            recovery: {
              ...recovery,
              status: "recovered",
              statusLabel: "Recovered",
              recoveredCents: 2_500,
              recoveredAt: "2026-11-21T00:00:00.000Z",
              nextStepAt: null,
            },
          },
        },
      ],
    });
    expect(won.view).toContainText("Recovered $25.00 on Nov 21, 2026");

    const spent = await shown({
      status: [{ body: linked }],
      invoice: [{ body: { recovery: { ...recovery, stepsSent: 3, nextStepAt: null, steps: [] } } }],
    });
    expect(spent.view).toContainText("3 steps sent");
    expect(spent.view).not.toContainText("Steps");

    const none = await shown({
      status: [{ body: linked }],
      invoice: [{ body: { recovery: null } }],
    });
    expect(none.view).toContainText("hasn't seen a payment on this invoice fail");
  });

  it("offers Stripe's sign-in view first when not linked, and asks nothing about the invoice", async () => {
    const { calls, wrapper } = await shown({ status: [{ body: unlinked() }] });
    expect(calls.map((c) => c.path)).toEqual(["status"]);
    expect(signInView(wrapper).props.primaryAction!.label).toBe("Sign in");
  });

  it("sends no id when the Dashboard names no invoice, and shows the refusal", async () => {
    // The mock always fills objectContext in, so it is taken out by hand.
    const base = getMockContextProps();
    const calls = mockBackend({
      status: [{ body: linked }],
      invoice: [{ status: 400, body: { error: "bad_request" } }],
    });
    const { wrapper, update } = render(
      <InvoiceDetail {...base} environment={{ ...base.environment, objectContext: null }} />,
    );
    await settle(update);
    expect(calls[1]).toMatchObject({ path: "invoice", body: { object_id: "" } });
    expect(bannerWords(wrapper.find(Banner))).toContain("couldn't be reached");
  });
});

describe("a read for the object a panel is open on", () => {
  it("starts over for a new object, and drops a late answer about the last one", async () => {
    const base = getMockContextProps();
    const answers: Record<string, (words: string) => void> = {};
    const load = (c: typeof base) =>
      new Promise<string>((resolve) => {
        answers[c.environment.objectContext!.id] = resolve;
      });
    const on = (id: string) => ({
      ...base,
      environment: { ...base.environment, objectContext: { id, object: "invoice" } },
    });
    const Harness = () => {
      const [id, setId] = useState("in_1");
      return (
        <Box>
          <Button onPress={() => setId("in_2")}>Next</Button>
          <Fetched context={on(id) as typeof base} load={load}>
            {(words) => <Box>{words}</Box>}
          </Fetched>
        </Box>
      );
    };
    const { wrapper, update } = render(<Harness />);
    await settle(update);
    button(wrapper, "Next")!.trigger("onPress");
    await settle(update);
    answers.in_1("about the first");
    await settle(update);
    expect(wrapper).not.toContainText("about the first");
    answers.in_2("about the second");
    await settle(update);
    expect(wrapper).toContainText("about the second");
  });
});
