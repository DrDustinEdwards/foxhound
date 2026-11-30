import { getMockContextProps, render } from "@stripe/ui-extension-sdk/testing";
import { Banner, Button, ContextView } from "@stripe/ui-extension-sdk/ui";

import { bannerWords, linked, mockBackend, settle, unlinked } from "../test-helpers";
import Home from "./Home";

jest.mock("@stripe/ui-extension-sdk/signature", () => ({
  __esModule: true,
  default: jest.fn(async () => "t=1,v1=sig"),
}));

const props = getMockContextProps();

async function shown(replies: Parameters<typeof mockBackend>[0]) {
  const calls = mockBackend(replies);
  const { wrapper, update } = render(<Home {...props} />);
  await settle(update);
  return { wrapper, update, calls };
}

const button = (wrapper: Awaited<ReturnType<typeof shown>>["wrapper"], label: string) =>
  wrapper.findAll(Button).find((node) => node.text.includes(label)) ?? null;

describe("the home view", () => {
  it("says a linked account is linked, naming its Foxhound account when it has a name", async () => {
    const { wrapper } = await shown({ status: [{ body: linked }] });
    expect(wrapper.find(ContextView)).toContainText("linked to Acme");
    const unnamed = await shown({ status: [{ body: { ...linked, accountName: null } }] });
    expect(unnamed.wrapper.find(ContextView)).toContainText("linked to your Foxhound account");
  });

  it("offers the sign-in link, and checks again on request", async () => {
    const { wrapper, update, calls } = await shown({
      status: [{ body: unlinked() }, { body: unlinked("d@example.com") }],
    });
    expect(button(wrapper, "Sign in to Foxhound")).toHaveProps({
      href: "https://foxhoundapp.com/stripe-app/link?t=tok",
      target: "_blank",
    });
    button(wrapper, "signed in")!.trigger("onPress");
    await settle(update);
    expect(calls.map((c) => c.path)).toEqual(["status", "status"]);
    expect(bannerWords(wrapper.find(Banner))).toContain("d@example.com asked to link");
  });

  it("attaches the waiting request only when the merchant confirms", async () => {
    const { wrapper, update, calls } = await shown({
      status: [{ body: unlinked("d@example.com") }],
      confirm: [{ body: linked }],
    });
    expect(calls.map((c) => c.path)).toEqual(["status"]);
    button(wrapper, "Confirm")!.trigger("onPress");
    await settle(update);
    expect(calls.map((c) => c.path)).toEqual(["status", "confirm"]);
    expect(wrapper.find(ContextView)).toContainText("linked to Acme");
  });

  it("says why a confirm was refused, and shows the status as it now is", async () => {
    const { wrapper, update } = await shown({
      status: [{ body: unlinked("d@example.com") }, { body: unlinked() }],
      confirm: [{ status: 409, body: { error: "no_pending_link" } }],
    });
    button(wrapper, "Confirm")!.trigger("onPress");
    await settle(update);
    expect(bannerWords(wrapper.find(Banner))).toContain("That request has expired");
    expect(button(wrapper, "Sign in to Foxhound")).not.toBeNull();
  });

  it("says when Foxhound is not ready, and when it cannot be reached", async () => {
    const notReady = await shown({ status: [{ status: 503, body: { error: "not_configured" } }] });
    expect(bannerWords(notReady.wrapper.find(Banner))).toContain("isn't ready");

    globalThis.fetch = jest.fn(async () => {
      throw new TypeError("network");
    }) as typeof fetch;
    const { wrapper, update } = render(<Home {...props} />);
    await settle(update);
    expect(bannerWords(wrapper.find(Banner))).toContain("couldn't be reached");
  });

  it("names a sandbox as one", async () => {
    const { wrapper } = await shown({ status: [{ body: unlinked(null, false) }] });
    expect(wrapper.find(ContextView)).toContainText("This is a sandbox");
  });
});
