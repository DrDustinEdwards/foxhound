import { getMockContextProps, render } from "@stripe/ui-extension-sdk/testing";
import { ContextView, Link } from "@stripe/ui-extension-sdk/ui";

import { dispute, linked, mockBackend, recovery, settle } from "../test-helpers";
import CustomerDetail from "./CustomerDetail";

jest.mock("@stripe/ui-extension-sdk/signature", () => ({
  __esModule: true,
  default: jest.fn(async () => "t=1,v1=sig"),
}));

const props = getMockContextProps({
  environment: { objectContext: { id: "cus_1", object: "customer" } },
  userContext: { locale: "en-US" },
});

async function shown(body: unknown) {
  const calls = mockBackend({ status: [{ body: linked }], customer: [{ body }] });
  const { wrapper, update } = render(<CustomerDetail {...props} />);
  await settle(update);
  return { view: wrapper.find(ContextView)!, calls, wrapper };
}

describe("the customer panel", () => {
  it("lists this customer's failed payments and disputes, each with its way into Foxhound", async () => {
    const { view, calls, wrapper } = await shown({ recoveries: [recovery], disputes: [dispute] });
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
    const empty = await shown({ recoveries: [], disputes: [] });
    expect(empty.view).toContainText("None.");
    const noDeadline = await shown({
      recoveries: [],
      disputes: [{ ...dispute, evidenceDeadline: null }],
    });
    expect(noDeadline.view).not.toContainText("Evidence due");
  });
});
