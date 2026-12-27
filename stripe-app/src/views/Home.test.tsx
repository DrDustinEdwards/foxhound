import { createOAuthState } from "@stripe/ui-extension-sdk/oauth";
import { getMockContextProps, render } from "@stripe/ui-extension-sdk/testing";
import { Banner, ContextView, Spinner } from "@stripe/ui-extension-sdk/ui";

import {
  bannerWords,
  footer,
  signInView,
  linked,
  mockBackend,
  settle,
  slot,
  summary,
  APPROVE_URL,
  backFromApproving,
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

  it("opens the linked account's console by way of /open, so it never opens another of the person's accounts", async () => {
    const { wrapper } = await shown({ status: [{ body: linked }], summary: [{ body: summary }] });
    expect(wrapper.find(ContextView)!.props.externalLink).toEqual({
      label: "Open Foxhound",
      href: "https://foxhoundapp.com/open?account=acc_1&to=%2Fconsole",
    });
    // Before the status is known there is no account to open.
    mockBackend({ status: [{ body: unlinked() }] });
    const loading = render(<Home {...props} />);
    expect(loading.wrapper.find(ContextView)!.props.externalLink).toBeUndefined();
    await settle(loading.update);
  });

  it("shows an unlinked account Stripe's sign-in view: the real steps, sign in or sign up, each back to Connect for this place", async () => {
    const { wrapper } = await shown({ status: [{ body: unlinked() }] });
    const view = signInView(wrapper);
    // The mock Dashboard is in test mode, not a sandbox.
    expect(view.props.description).toBe(
      "Link this Stripe account to Foxhound: sign in to Foxhound or create an account, press Connect Stripe test mode, and approve Foxhound on Stripe.",
    );
    expect(view.props.primaryAction).toEqual({
      label: "Sign in",
      href: `https://foxhoundapp.com/login?next=${encodeURIComponent("/connect?place=test")}`,
      target: "_blank",
    });
    const foot = footer(view);
    expect(foot.text).toContain("Don't have an account? Sign up");
    expect(foot.find("Link")!.props).toMatchObject({
      href: `https://foxhoundapp.com/signup?next=${encodeURIComponent("/connect?place=test")}`,
      target: "_blank",
    });
    expect(foot.text).toContain("This updates by itself once you've approved Foxhound on Stripe.");
  });

  it("names the button for the place the Dashboard is in: live mode, test mode or a sandbox", async () => {
    const place = async (mode: "live" | "test", isSandbox: boolean) => {
      mockBackend({ status: [{ body: unlinked(null, mode === "live") }] });
      const base = getMockContextProps();
      const { wrapper, update } = render(
        <Home
          {...base}
          environment={{ ...base.environment, mode }}
          userContext={{ ...base.userContext, account: { ...base.userContext.account, isSandbox } }}
        />,
      );
      await settle(update);
      return signInView(wrapper).props;
    };
    const live = await place("live", false);
    expect(live.description).toContain("press Connect Stripe, and approve");
    expect(live.description).not.toContain("test data");
    expect(live.primaryAction!.href).toContain(encodeURIComponent("/connect?place=live"));
    const sandbox = await place("test", true);
    expect(sandbox.description).toContain("press Connect a Stripe sandbox, and approve");
    expect(sandbox.description).toContain("This is test data");
    expect(sandbox.primaryAction!.href).toContain(encodeURIComponent("/connect?place=sandbox"));
  });

  it("checks again on request, and says what is missing when nothing has been approved yet", async () => {
    const { wrapper, update, calls } = await shown({
      status: [{ body: unlinked() }, { body: unlinked() }, { body: unlinked("d@example.com") }],
    });
    signInView(wrapper).props.secondaryAction.onPress();
    expect(footer(signInView(wrapper)).text).toContain("Checking...");
    await settle(update);
    expect(footer(signInView(wrapper)).text).toContain(
      "Foxhound hasn't received an approved install from this Stripe account yet. On foxhoundapp.com, press Connect Stripe test mode",
    );
    signInView(wrapper).props.secondaryAction.onPress();
    await settle(update);
    expect(calls.map((c) => c.path)).toEqual(["status", "status", "status"]);
    expect(signInView(wrapper).props.description).toContain("d@example.com asked to link");
  });

  it("shows Confirm by itself once a sign-in asks, without a press", async () => {
    const { wrapper, update, calls } = await shown({
      status: [{ body: unlinked() }, { body: unlinked() }, { body: unlinked("d@example.com") }],
    });
    const confirm = () => signInView(wrapper).props.primaryAction!;
    expect(confirm().label).toBe("Sign in");
    vi.advanceTimersByTime(WAIT_POLL_MS);
    await settle(update);
    expect(confirm().label).toBe("Sign in");
    vi.advanceTimersByTime(WAIT_POLL_MS);
    await settle(update);
    expect(calls.map((c) => c.path)).toEqual(["status", "status", "status"]);
    expect(confirm().label).toBe("Confirm");
    // Waiting ends once a sign-in has asked.
    vi.advanceTimersByTime(WAIT_POLL_MS * 3);
    await settle(update);
    expect(calls).toHaveLength(3);
  });

  it("keeps waiting through a failed check, and stops after a while", async () => {
    const { wrapper, update, calls } = await shown({
      status: [{ body: unlinked() }, { status: 500, body: {} }],
    });
    vi.advanceTimersByTime(WAIT_POLL_MS);
    await settle(update);
    expect(signInView(wrapper).props.primaryAction!.label).toBe("Sign in");
    vi.advanceTimersByTime(WAIT_POLL_LIMIT_MS * 2);
    await settle(update);
    expect(calls).toHaveLength(1 + WAIT_POLL_LIMIT_MS / WAIT_POLL_MS);
  });

  it("says when a check can't reach Foxhound", async () => {
    const { wrapper, update } = await shown({
      status: [{ body: unlinked() }, { status: 500, body: {} }],
    });
    signInView(wrapper).props.secondaryAction.onPress();
    await settle(update);
    expect(bannerWords(wrapper.find(Banner))).toContain("couldn't be reached");
  });

  it("sends Confirm to foxhoundapp.com to approve, says the request waits 30 minutes, and attaches it when the Dashboard brings the answer back", async () => {
    const { wrapper, calls } = await shown({
      status: [{ body: unlinked("d@example.com", false) }],
    });
    expect(calls.map((c) => c.path)).toEqual(["status"]);
    const view = signInView(wrapper);
    expect(view.props.description).toBe(
      "d@example.com asked to link this Stripe account to Foxhound. If that's you, press Confirm and approve on foxhoundapp.com, signed in as d@example.com. The request waits 30 minutes. This is test data: its Foxhound account sends no emails and bills nothing.",
    );
    expect(view.props.primaryAction).toEqual({
      label: "Confirm",
      href: APPROVE_URL,
      target: "_blank",
    });
    expect(view.props.secondaryAction).toEqual({
      label: "Not me, start over",
      href: "https://foxhoundapp.com/connect?place=test",
      target: "_blank",
    });

    const back = mockBackend({
      status: [{ body: unlinked("d@example.com") }],
      confirm: [{ body: linked }],
      summary: [{ body: summary }],
    });
    const returned = render(<Home {...backFromApproving({ code: "co_1", verifier: "ve_1" })} />);
    await settle(returned.update);
    expect(back.map((c) => c.path).sort()).toEqual(["confirm", "status", "summary"]);
    expect(back.find((c) => c.path === "confirm")!.body).toMatchObject({
      code: "co_1",
      verifier: "ve_1",
    });
    expect(returned.wrapper.find(ContextView)).toContainText(
      "linked to the Foxhound account “Acme”",
    );
  });

  it("holds Confirm until Stripe has made the approve link's PKCE pair", async () => {
    vi.mocked(createOAuthState).mockReturnValueOnce(new Promise(() => {}));
    const { wrapper } = await shown({ status: [{ body: unlinked("d@example.com") }] });
    const view = signInView(wrapper);
    expect(view.props.primaryAction).toBeUndefined();
    expect(footer(view).find("Spinner")).not.toBeNull();
  });

  it("says why a confirm was refused, and shows the status as it now is", async () => {
    mockBackend({
      status: [{ body: unlinked("d@example.com") }, { body: unlinked() }],
      confirm: [{ status: 409, body: { error: "no_pending_link" } }],
    });
    const { wrapper, update } = render(
      <Home {...backFromApproving({ code: "co_1", verifier: "ve_1" })} />,
    );
    await settle(update);
    const view = signInView(wrapper);
    expect(bannerWords(footer(view).find("Banner"))).toContain(
      "Connect again on foxhoundapp.com to make a new one",
    );
    expect(view.props.primaryAction!.label).toBe("Sign in");
  });

  it("says so when the person canceled on foxhoundapp.com, and confirms nothing", async () => {
    const calls = mockBackend({ status: [{ body: unlinked("d@example.com") }] });
    const { wrapper, update } = render(<Home {...backFromApproving({ error: "access_denied" })} />);
    await settle(update);
    expect(calls.map((c) => c.path)).toEqual(["status"]);
    expect(bannerWords(footer(signInView(wrapper)).find("Banner"))).toContain(
      "canceled on foxhoundapp.com",
    );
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

  it("says when recovery is off, with the way to set it up", async () => {
    const { wrapper } = await shown({
      status: [{ body: linked }],
      summary: [{ body: { ...summary, recoveryOff: true } }],
    });
    const banner = wrapper.find(Banner)!;
    expect(bannerWords(banner)).toBe(
      "Recovery is off No customer is emailed and no card is retried.",
    );
    expect(slot(banner.props.actions).find("Link")!.props.href).toBe(
      "https://foxhoundapp.com/open?account=acc_1&to=%2Fsetup",
    );
  });

  it("tells an owner back from confirming on a linked account that they can approve, or why not", async () => {
    const back = async (confirm: { status?: number; body: unknown }) => {
      const calls = mockBackend({
        status: [{ body: linked }, { body: linked }],
        confirm: [confirm],
        summary: [{ body: summary }],
      });
      const view = render(<Home {...backFromApproving({ code: "co_1", verifier: "ve_1" })} />);
      expect(view.wrapper.find(Spinner)).not.toBeNull();
      await settle(view.update);
      expect(calls.filter((c) => c.path === "confirm")).toHaveLength(1);
      return bannerWords(view.wrapper.find(Banner));
    };
    expect(await back({ body: linked })).toContain("An owner can now approve disputes here.");
    // Confirm is not on this view, so it says where it is.
    for (const error of ["no_pending_link", "wrong_code", "code_locked"])
      expect(await back({ status: 409, body: { error } })).toContain(
        "Open a dispute's response here and press Confirm again.",
      );
    expect(await back({ status: 503, body: { error: "not_configured" } })).toContain("isn't ready");

    mockBackend({ status: [{ body: linked }], summary: [{ body: summary }] });
    const canceled = render(<Home {...backFromApproving({ error: "access_denied" })} />);
    await settle(canceled.update);
    expect(bannerWords(canceled.wrapper.find(Banner))).toContain("open a dispute's response here");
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
});
