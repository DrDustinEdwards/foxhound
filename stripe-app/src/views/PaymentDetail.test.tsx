import { ContextView, Link } from "@stripe/ui-extension-sdk/ui";

import { shown, onObject, dispute, linked, recovery } from "../test-helpers";
import PaymentDetail from "./PaymentDetail";

const props = onObject("pi_1", "payment_intent");

async function panel(body: unknown) {
  const view = await shown(<PaymentDetail {...props} />, {
    status: [{ body: linked }],
    payment: [{ body }],
  });
  return { ...view, view: view.wrapper.find(ContextView)! };
}

describe("the payment panel", () => {
  it("lists this payment's disputes, each with its way into Foxhound", async () => {
    const { view, calls, wrapper } = await panel({ recovery: null, disputes: [dispute] });
    expect(calls[1]).toMatchObject({ path: "payment", body: { object_id: "pi_1" } });
    expect(view).toContainText("$99.00 disputed (product not received): Pending review");
    expect(wrapper.findAll(Link).map((l) => l.props.href)).toEqual([
      "https://foxhoundapp.com/disputes/d_1",
    ]);
  });

  it("shows a one-time payment's failure and its emails, with no retries", async () => {
    const { view, wrapper } = await panel({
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
    const { view } = await panel({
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
