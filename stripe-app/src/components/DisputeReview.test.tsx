import { createOAuthState } from "@stripe/ui-extension-sdk/oauth";
import { getMockContextProps, render } from "@stripe/ui-extension-sdk/testing";
import { Banner, FocusView, Spinner } from "@stripe/ui-extension-sdk/ui";

import PaymentDetail from "../views/PaymentDetail";
import {
  APPROVE_URL,
  bannerWords,
  button,
  dispute,
  linked,
  mockBackend,
  review,
  settle,
  type Reply,
} from "../test-helpers";

const props = getMockContextProps({
  environment: { objectContext: { id: "pi_1", object: "payment_intent" } },
  userContext: { locale: "en-US" },
});

/** The payment panel with one dispute, its response opened for review. */
async function opened(reviewed: unknown, more: Record<string, Reply[]> = {}) {
  const calls = mockBackend({
    status: [{ body: linked }],
    payment: [{ body: { disputes: [dispute] } }],
    dispute: [{ body: reviewed }],
    ...more,
  });
  const { wrapper, update } = render(<PaymentDetail {...props} />);
  await settle(update);
  expect(wrapper.find(FocusView)!.props.shown).toBe(false);
  button(wrapper, "Review response")!.trigger("onPress");
  await settle(update);
  return { wrapper, update, calls, drawer: () => wrapper.find(FocusView)! };
}

describe("reviewing a dispute response in Stripe", () => {
  it("shows the saved evidence, and submits only after a second, explicit yes", async () => {
    const done = {
      ...review,
      dispute: { ...dispute, stateLabel: "Submitted" },
      approvable: false,
      canApprove: false,
    };
    const { wrapper, update, calls, drawer } = await opened(review, { approve: [{ body: done }] });
    expect(calls[2]).toMatchObject({ path: "dispute", body: { dispute_id: "d_1" } });
    expect(drawer()).toContainText("The customer received the order.");
    expect(drawer()).toContainText("Tracking number: 1Z999");
    expect(drawer()).toContainText("receipt.pdf");

    button(wrapper, "Approve and submit")!.trigger("onPress");
    await settle(update);
    expect(bannerWords(wrapper.find(Banner))).toContain("can't be changed after");
    button(wrapper, "Cancel")!.trigger("onPress");
    await settle(update);
    expect(button(wrapper, "Submit to Stripe")).toBeNull();

    button(wrapper, "Approve and submit")!.trigger("onPress");
    await settle(update);
    button(wrapper, "Submit to Stripe")!.trigger("onPress");
    await settle(update);
    expect(calls.map((c) => c.path)).toEqual(["status", "payment", "dispute", "approve"]);
    expect(calls[3]).toMatchObject({ body: { dispute_id: "d_1", evidence_hash: "h_1" } });
    expect(drawer()).toContainText("Submitted");
    expect(button(wrapper, "Approve and submit")).toBeNull();
    // The line in the panel says so too, without a reload.
    drawer().props.setShown!(false);
    await settle(update);
    expect(wrapper).toContainText("$99.00 disputed (product not received): Submitted");
  });

  it("says why a submission was refused, and keeps the response to try again", async () => {
    const { wrapper, update } = await opened(review, {
      approve: [
        {
          status: 400,
          body: { error: "approve_failed", reason: "Stripe did not accept the submission: late" },
        },
        { status: 403, body: { error: "not_owner" } },
        { status: 400, body: { error: "approve_failed" } },
      ],
    });
    const attempt = async () => {
      button(wrapper, "Approve and submit")!.trigger("onPress");
      await settle(update);
      button(wrapper, "Submit to Stripe")!.trigger("onPress");
      await settle(update);
    };
    await attempt();
    expect(bannerWords(wrapper.find(Banner))).toContain(
      "Stripe did not accept the submission: late",
    );
    await attempt();
    expect(bannerWords(wrapper.find(Banner))).toContain(
      "Only an owner of the Foxhound account can approve",
    );
    await attempt();
    expect(bannerWords(wrapper.find(Banner))).toContain("Foxhound couldn't submit this response.");
    // Nothing answers at all.
    await attempt();
    expect(bannerWords(wrapper.find(Banner))).toContain("Foxhound couldn't be reached");
  });

  it("sends an owner Stripe does not know yet to confirm it on foxhoundapp.com, and offers no approval", async () => {
    const { wrapper, drawer } = await opened({
      ...review,
      narrative: "",
      fields: [],
      files: [],
      canApprove: false,
    });
    expect(drawer()).toContainText("No written response saved yet.");
    expect(drawer()).toContainText("confirm once on foxhoundapp.com that you are an owner");
    expect(button(wrapper, "Confirm")!.props).toMatchObject({
      href: APPROVE_URL,
      target: "_blank",
    });
    expect(button(wrapper, "Approve and submit")).toBeNull();
  });

  it("holds Confirm until Stripe has made the link's PKCE pair", async () => {
    vi.mocked(createOAuthState).mockReturnValueOnce(new Promise(() => {}));
    const { wrapper } = await opened({ ...review, canApprove: false });
    expect(button(wrapper, "Confirm")).toBeNull();
    expect(wrapper.find(Spinner)).not.toBeNull();
  });

  it("closes when the drawer asks to", async () => {
    const { update, drawer } = await opened({ ...review, approvable: false, canApprove: false });
    expect(drawer()).not.toContainText("confirm once");
    drawer().props.setShown!(false);
    await settle(update);
    expect(drawer().props.shown).toBe(false);
  });
});
