import { getMockContextProps, render } from "@stripe/ui-extension-sdk/testing";
import { ContextView, Link } from "@stripe/ui-extension-sdk/ui";

import { dispute, linked, mockBackend, settle } from "../test-helpers";
import PaymentDetail from "./PaymentDetail";

jest.mock("@stripe/ui-extension-sdk/signature", () => ({
  __esModule: true,
  default: jest.fn(async () => "t=1,v1=sig"),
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
    const { view, calls, wrapper } = await shown({ disputes: [dispute] });
    expect(calls[1]).toMatchObject({ path: "payment", body: { object_id: "pi_1" } });
    expect(view).toContainText("$99.00 disputed (product not received): Pending review");
    expect(wrapper.findAll(Link).map((l) => l.props.href)).toEqual([
      "https://foxhoundapp.com/disputes/d_1",
    ]);
  });

  it("says none when the payment has no dispute", async () => {
    const { view } = await shown({ disputes: [] });
    expect(view).toContainText("None.");
  });
});
