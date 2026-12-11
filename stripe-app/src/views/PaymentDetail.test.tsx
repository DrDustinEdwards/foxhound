import { getMockContextProps, render } from "@stripe/ui-extension-sdk/testing";
import { ContextView, Link } from "@stripe/ui-extension-sdk/ui";

import { dispute, linked, mockBackend, recovery, settle } from "../test-helpers";
import PaymentDetail from "./PaymentDetail";

vi.mock("@stripe/ui-extension-sdk/signature", () => ({
  __esModule: true,
  default: vi.fn(async () => "t=1,v1=sig"),
}));

const props = getMockContextProps({
  environment: { objectContext: { id: "pi_1", object: "payment_intent" } },
  userContext: { locale: "en-US" },
});

async function shown(body: unknown) {
  const calls = mockBackend({ status: [{ body: linked }], payment: [{ body }] });
  const { wrapper, update } = render(<PaymentDetail {...props} />);
  await settle(update);
  return { view: wrapper.find(ContextView)!, calls, wrapper };
}

describe("the payment panel", () => {
  it("lists this payment's disputes, each with its way into Foxhound", async () => {
    const { view, calls, wrapper } = await shown({ recovery: null, disputes: [dispute] });
    expect(calls[1]).toMatchObject({ path: "payment", body: { object_id: "pi_1" } });
    expect(view).toContainText("$99.00 disputed (product not received): Pending review");
    expect(wrapper.findAll(Link).map((l) => l.props.href)).toEqual([
      "https://foxhoundapp.com/disputes/d_1",
    ]);
  });

  it("says none when the payment has no dispute", async () => {
    const { view } = await shown({ recovery: null, disputes: [] });
    expect(view).toContainText("None.");
    expect(view).not.toContainText("failed on");
  });

  it("shows a one-time payment's failure and its emails, with no retries", async () => {
    const { view, wrapper } = await shown({
      recovery: {
        ...recovery,
        invoiceId: "pi_1",
        kind: "checkout",
        kindLabel: "Checkout payment",
        stepsTotal: 2,
        steps: [{ label: "Email", at: "2026-11-21T00:00:00.000Z", outcome: "Sent" }],
      },
      disputes: [],
    });
    expect(view).toContainText("$25.00 failed on Nov 20, 2026: Active");
    expect(view).toContainText("Checkout payment");
    expect(view).toContainText("Nov 21, 2026EmailSent");
    expect(wrapper.findAll(Link).map((l) => l.props.href)).toEqual([
      "https://foxhoundapp.com/recovery/payments/fp_1",
    ]);
  });

  it("says plainly when the payment has no customer email, so nothing can be sent", async () => {
    const { view } = await shown({
      recovery: {
        ...recovery,
        kind: "payment",
        kindLabel: "One-time payment",
        hasCustomerEmail: false,
        stepsTotal: 0,
        stepsSent: 0,
        nextStepAt: null,
        steps: [],
      },
      disputes: [],
    });
    expect(view).toContainText("No customer email on this payment, so no email can be sent.");
    expect(view).not.toContainText("next on");
  });
});
