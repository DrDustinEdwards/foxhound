import { ContextView, Link } from "@stripe/ui-extension-sdk/ui";

import { shown, onObject, dispute, linked, recovery } from "../test-helpers";
import CustomerDetail from "./CustomerDetail";

const props = onObject("cus_1", "customer");

async function panel(body: unknown) {
  const view = await shown(<CustomerDetail {...props} />, {
    status: [{ body: linked }],
    customer: [{ body }],
  });
  return { ...view, view: view.wrapper.find(ContextView)! };
}

describe("the customer panel", () => {
  it("lists this customer's failed payments and disputes, each with its way into Foxhound", async () => {
    const { view, calls, wrapper } = await panel({ recoveries: [recovery], disputes: [dispute] });
    expect(calls[1]).toMatchObject({ path: "customer", body: { object_id: "cus_1" } });
    expect(view).toContainText("$25.00 failed on Nov 20, 2026: Active");
    expect(view).toContainText("$99.00 disputed (product not received): Pending review");
    expect(view).toContainText("Evidence due Nov 23, 2026");
    expect(wrapper.findAll(Link).map((l) => l.props.href)).toEqual([
      "https://foxhoundapp.com/recovery/payments/fp_1",
      "https://foxhoundapp.com/disputes/d_1",
    ]);
  });

  it("says none when there is nothing, and leaves out a deadline a dispute does not have", async () => {
    const empty = await panel({ recoveries: [], disputes: [] });
    expect(empty.view).toContainText("None.");
    const noDeadline = await panel({
      recoveries: [],
      disputes: [{ ...dispute, evidenceDeadline: null }],
    });
    expect(noDeadline.view).not.toContainText("Evidence due");
  });
});
