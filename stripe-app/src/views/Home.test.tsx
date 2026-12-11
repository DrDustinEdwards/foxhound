import { getMockContextProps, render } from "@stripe/ui-extension-sdk/testing";
import { Banner, ContextView } from "@stripe/ui-extension-sdk/ui";

import {
  bannerWords,
  button,
  link,
  linked,
  mockBackend,
  settle,
  summary,
  typeCode,
  unlinked,
} from "../test-helpers";
import { WAIT_POLL_LIMIT_MS, WAIT_POLL_MS } from "../lib/useFoxhound";
import Home from "./Home";

const props = getMockContextProps();

async function shown(replies: Parameters<typeof mockBackend>[0]) {
  const calls = mockBackend(replies);
  const { wrapper, update } = render(<Home {...props} />);
  await settle(update);
  return { wrapper, update, calls };
}

describe("the home view", () => {
  it("says a linked account is linked, naming its Foxhound account when it has a name", async () => {
    const { wrapper } = await shown({ status: [{ body: linked }], summary: [{ body: summary }] });
    expect(wrapper.find(ContextView)).toContainText("linked to the Foxhound account “Acme”");
    const unnamed = await shown({
      status: [{ body: { ...linked, accountName: null } }],
      summary: [{ body: summary }],
    });
    expect(unnamed.wrapper.find(ContextView)).toContainText("linked to your Foxhound account");
  });

  it("offers the sign-in link, and checks again on request", async () => {
    const { wrapper, update, calls } = await shown({
      status: [{ body: unlinked() }, { body: unlinked("d@example.com") }],
    });
    expect(link(wrapper, "Sign in to Foxhound")).toHaveProps({
      href: "https://foxhoundapp.com/connect",
      target: "_blank",
    });
    button(wrapper, "signed in")!.trigger("onPress");
    await settle(update);
    expect(calls.map((c) => c.path)).toEqual(["status", "status"]);
    expect(bannerWords(wrapper.find(Banner))).toContain("d@example.com asked to link");
  });

  it("shows Confirm by itself once a sign-in asks, without a press", async () => {
    const { wrapper, update, calls } = await shown({
      status: [{ body: unlinked() }, { body: unlinked() }, { body: unlinked("d@example.com") }],
    });
    expect(button(wrapper, "Confirm")).toBeNull();
    vi.advanceTimersByTime(WAIT_POLL_MS);
    await settle(update);
    expect(button(wrapper, "Confirm")).toBeNull();
    vi.advanceTimersByTime(WAIT_POLL_MS);
    await settle(update);
    expect(calls.map((c) => c.path)).toEqual(["status", "status", "status"]);
    expect(button(wrapper, "Confirm")).not.toBeNull();
    // Waiting ends once a sign-in has asked.
    vi.advanceTimersByTime(WAIT_POLL_MS * 3);
    await settle(update);
    expect(calls).toHaveLength(3);
  });

  it("says so when a check finds no sign-in yet", async () => {
    const { wrapper, update } = await shown({
      status: [{ body: unlinked() }, { body: unlinked() }],
    });
    button(wrapper, "signed in")!.trigger("onPress");
    await settle(update);
    expect(wrapper.find(ContextView)).toContainText("hasn't seen your sign-in yet");
  });

  it("keeps waiting through a failed check, and stops after a while", async () => {
    const { wrapper, update, calls } = await shown({
      status: [{ body: unlinked() }, { status: 500, body: {} }],
    });
    vi.advanceTimersByTime(WAIT_POLL_MS);
    await settle(update);
    expect(link(wrapper, "Sign in to Foxhound")).not.toBeNull();
    vi.advanceTimersByTime(WAIT_POLL_LIMIT_MS * 2);
    await settle(update);
    expect(calls).toHaveLength(1 + WAIT_POLL_LIMIT_MS / WAIT_POLL_MS);
  });

  it("says when a check can't reach Foxhound", async () => {
    const { wrapper, update } = await shown({
      status: [{ body: unlinked() }, { status: 500, body: {} }],
    });
    button(wrapper, "signed in")!.trigger("onPress");
    await settle(update);
    expect(bannerWords(wrapper.find(Banner))).toContain("couldn't be reached");
  });

  it("attaches the waiting request only when the merchant confirms", async () => {
    const { wrapper, update, calls } = await shown({
      status: [{ body: unlinked("d@example.com") }],
      confirm: [{ body: linked }],
      summary: [{ body: summary }],
    });
    expect(calls.map((c) => c.path)).toEqual(["status"]);
    // Confirm waits for all six digits of the code foxhoundapp.com shows, however they are typed.
    expect(button(wrapper, "Confirm")!.props.disabled).toBe(true);
    typeCode(wrapper, "123 45");
    await settle(update);
    expect(button(wrapper, "Confirm")!.props.disabled).toBe(true);
    typeCode(wrapper, " 123 456 ");
    await settle(update);
    expect(button(wrapper, "Confirm")!.props.disabled).toBe(false);
    button(wrapper, "Confirm")!.trigger("onPress");
    await settle(update);
    expect(calls.map((c) => c.path)).toEqual(["status", "confirm", "summary"]);
    expect(calls[1].body).toMatchObject({ code: "123456" });
    expect(wrapper.find(ContextView)).toContainText("linked to the Foxhound account “Acme”");
  });

  it("says why a confirm was refused, and shows the status as it now is", async () => {
    const { wrapper, update } = await shown({
      status: [{ body: unlinked("d@example.com") }, { body: unlinked() }],
      confirm: [{ status: 409, body: { error: "no_pending_link" } }],
    });
    typeCode(wrapper, "123456");
    await settle(update);
    button(wrapper, "Confirm")!.trigger("onPress");
    await settle(update);
    expect(bannerWords(wrapper.find(Banner))).toContain("That request has expired");
    expect(link(wrapper, "Sign in to Foxhound")).not.toBeNull();
  });

  it("says when Foxhound is not ready, and when it cannot be reached", async () => {
    const notReady = await shown({ status: [{ status: 503, body: { error: "not_configured" } }] });
    expect(bannerWords(notReady.wrapper.find(Banner))).toContain("isn't ready");

    globalThis.fetch = vi.fn(async () => {
      throw new TypeError("network");
    }) as typeof fetch;
    const { wrapper, update } = render(<Home {...props} />);
    await settle(update);
    expect(bannerWords(wrapper.find(Banner))).toContain("couldn't be reached");
  });

  it("shows a linked account the console's headline figures, in each currency", async () => {
    const { wrapper } = await shown({ status: [{ body: linked }], summary: [{ body: summary }] });
    const view = wrapper.find(ContextView);
    expect(view).toContainText("Recovered this month");
    expect(view).toContainText("$1,250.00, ¥5,000");
    expect(view).toContainText("42%");
    expect(view).toContainText("$99.00");
    expect(view).toContainText("1 payment in recovery");
    expect(view).toContainText("2 due within 48 hours");
  });

  it("says when there is nothing yet, and when the figures cannot be had", async () => {
    const empty = await shown({
      status: [{ body: linked }],
      summary: [
        {
          body: {
            ...summary,
            recoveredThisMonth: [],
            recoveryRatePct: null,
            atRisk: [],
            activeSequenceCount: 0,
            openDisputeCount: 0,
            disputesDueSoonCount: 0,
          },
        },
      ],
    });
    const view = empty.wrapper.find(ContextView);
    expect(view).toContainText("No failed payments yet");
    expect(view).toContainText("0 payments in recovery");
    expect(view).not.toContainText("due within");

    const refused = await shown({
      status: [{ body: linked }],
      summary: [{ status: 409, body: { error: "not_linked" } }],
    });
    expect(bannerWords(refused.wrapper.find(Banner))).toContain("no longer linked");
  });

  it("says so when the figures' call fails on the network", async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/status")) return new Response(JSON.stringify(linked));
      throw new TypeError("network");
    }) as typeof fetch;
    const { wrapper, update } = render(<Home {...props} />);
    await settle(update);
    expect(wrapper.find(ContextView)).toContainText("linked to the Foxhound account “Acme”");
    expect(bannerWords(wrapper.find(Banner))).toContain("couldn't be reached");
  });

  it("says a test install is one", async () => {
    const { wrapper } = await shown({ status: [{ body: unlinked(null, false) }] });
    expect(wrapper.find(ContextView)).toContainText("This is test data");
  });
});
