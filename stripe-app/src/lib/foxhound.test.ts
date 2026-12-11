import fetchStripeSignature from "@stripe/ui-extension-sdk/signature";
import { getMockContextProps } from "@stripe/ui-extension-sdk/testing";

import { mockBackend, unlinked } from "../test-helpers";
import { approveDispute, confirmLink, fetchInvoice, fetchStatus, FoxhoundError } from "./foxhound";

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

  it("sends the code and names the Stripe account on confirm, with an empty name when the Dashboard has none", async () => {
    const calls = mockBackend({ confirm: [{ body: unlinked() }, { body: unlinked() }] });
    await confirmLink(getMockContextProps(), "123456");
    const base = getMockContextProps();
    const unnamed = { ...base.userContext.account, name: null };
    await confirmLink(
      { ...base, userContext: { ...base.userContext, account: unnamed } },
      "654321",
    );
    expect(calls.map((c) => c.body)).toMatchObject([
      { account_name: "Test Business", code: "123456" },
      { account_name: "", code: "654321" },
    ]);
  });

  it("reports a refusal by its code and reason, and an empty error body by its status", async () => {
    mockBackend({
      confirm: [
        { status: 409, body: { error: "link_refused", reason: "held_elsewhere" } },
        { status: 500, body: null },
      ],
    });
    const live = getMockContextProps({ environment: { mode: "live" } });
    await expect(confirmLink(live, "123456")).rejects.toMatchObject({
      code: "link_refused",
      reason: "held_elsewhere",
    });
    await expect(confirmLink(live, "123456")).rejects.toMatchObject({ code: "http_500" });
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
