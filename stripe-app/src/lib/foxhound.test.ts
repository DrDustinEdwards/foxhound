import { getMockContextProps } from "@stripe/ui-extension-sdk/testing";

import { mockBackend, unlinked } from "../test-helpers";
import { confirmLink, fetchStatus, FoxhoundError } from "./foxhound";

vi.mock("@stripe/ui-extension-sdk/signature", () => ({
  __esModule: true,
  default: vi.fn(async () => "t=1,v1=sig"),
}));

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

  it("names the Stripe account on confirm, and sends an empty name when the Dashboard has none", async () => {
    const calls = mockBackend({ confirm: [{ body: unlinked() }, { body: unlinked() }] });
    await confirmLink(getMockContextProps());
    const base = getMockContextProps();
    await confirmLink({
      ...base,
      userContext: { ...base.userContext, account: { ...base.userContext.account, name: null } },
    });
    expect(calls.map((c) => (c.body as { account_name: string }).account_name)).toEqual([
      "Test Business",
      "",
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
    await expect(confirmLink(live)).rejects.toMatchObject({
      code: "link_refused",
      reason: "held_elsewhere",
    });
    await expect(confirmLink(live)).rejects.toMatchObject({ code: "http_500" });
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
