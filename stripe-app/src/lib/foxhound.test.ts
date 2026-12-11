import fetchStripeSignature from "@stripe/ui-extension-sdk/signature";
import { getMockContextProps } from "@stripe/ui-extension-sdk/testing";

import { mockBackend, unlinked } from "../test-helpers";
import {
  approveDispute,
  authorizeUrl,
  confirmLink,
  fetchInvoice,
  fetchStatus,
  FoxhoundError,
} from "./foxhound";

const PROOF = { code: "co_1", verifier: "ve_1" };

describe("the backend client", () => {
  it("sends exactly the signed fields, in the Dashboard's mode, with the signature", async () => {
    const calls = mockBackend({ status: [{ body: unlinked() }] });
    expect(await fetchStatus(getMockContextProps())).toEqual(unlinked());
    expect(calls).toEqual([
      {
        path: "status",
        body: { livemode: false, user_id: "usr_1234", account_id: "acct_1234" },
        signature: "t=1,v1=sig",
      },
    ]);
  });

  it("asks for a signature made for the one call: its route, and the object it is about", async () => {
    const sign = vi.mocked(fetchStripeSignature);
    sign.mockClear();
    mockBackend({
      status: [{ body: unlinked() }],
      invoice: [{ body: { recovery: null } }],
      approve: [{ body: {} }],
    });
    const onInvoice = getMockContextProps({
      environment: { mode: "live", objectContext: { id: "in_1", object: "invoice" } },
    });
    await fetchStatus(onInvoice);
    await fetchInvoice(onInvoice);
    await approveDispute(onInvoice, "d_1");
    expect(sign.mock.calls.map(([payload]) => payload)).toEqual([
      { livemode: true, route: "status", object: "" },
      { livemode: true, route: "invoice", object: "in_1" },
      { livemode: true, route: "approve", object: "d_1" },
    ]);
  });

  it("sends the code and verifier and names the Stripe account on confirm, with an empty name when the Dashboard has none", async () => {
    const calls = mockBackend({ confirm: [{ body: unlinked() }, { body: unlinked() }] });
    await confirmLink(getMockContextProps(), { code: "co_1", verifier: "ve_1" });
    const base = getMockContextProps();
    const unnamed = { ...base.userContext.account, name: null };
    await confirmLink(
      { ...base, userContext: { ...base.userContext, account: unnamed } },
      { code: "co_2", verifier: "ve_2" },
    );
    expect(calls.map((c) => c.body)).toMatchObject([
      { account_name: "Test Business", code: "co_1", verifier: "ve_1" },
      { account_name: "", code: "co_2", verifier: "ve_2" },
    ]);
  });

  it("sends a live Dashboard to approve with its own account, mode and return address", () => {
    const live = getMockContextProps({ environment: { mode: "live" } });
    const url = new URL(authorizeUrl(live, { state: "st", challenge: "ch" }));
    expect(`${url.origin}${url.pathname}`).toBe("https://foxhoundapp.com/stripe-app/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      stripe_account: "acct_1234",
      mode: "live",
      state: "st",
      code_challenge: "ch",
      code_challenge_method: "S256",
      redirect_uri: "https://dashboard.stripe.com/apps-oauth/foxhound",
    });
  });

  it("reports a refusal by its code and reason, and an empty error body by its status", async () => {
    mockBackend({
      confirm: [
        { status: 409, body: { error: "link_refused", reason: "held_elsewhere" } },
        { status: 500, body: null },
      ],
    });
    const live = getMockContextProps({ environment: { mode: "live" } });
    await expect(confirmLink(live, PROOF)).rejects.toMatchObject({
      code: "link_refused",
      reason: "held_elsewhere",
    });
    await expect(confirmLink(live, PROOF)).rejects.toMatchObject({ code: "http_500" });
  });

  it("reports an answer that is not JSON by its status", async () => {
    globalThis.fetch = vi.fn(
      async () => new Response("Bad gateway", { status: 502 }),
    ) as typeof fetch;
    const error = await fetchStatus(getMockContextProps()).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(FoxhoundError);
    expect(error).toMatchObject({ code: "http_502" });
  });
});
