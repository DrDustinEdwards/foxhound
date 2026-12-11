import { getMockContextProps, render } from "@stripe/ui-extension-sdk/testing";
import { Banner, OnboardingView } from "@stripe/ui-extension-sdk/ui";

import {
  bannerWords,
  button,
  linked,
  mockBackend,
  settle,
  APPROVE_URL,
  backFromApproving,
  unlinked,
} from "../test-helpers";
import Onboarding from "./Onboarding";

async function view(body: unknown, status = 200) {
  mockBackend({ status: [{ status, body }] });
  const { wrapper, update } = render(<Onboarding {...getMockContextProps()} />);
  await settle(update);
  return wrapper.find(OnboardingView)!;
}

const steps = (node: Awaited<ReturnType<typeof view>>) =>
  node.props.tasks.map((t: { status?: string }) => t.status);

describe("the onboarding view", () => {
  it("starts at sign-in", async () => {
    const node = await view(unlinked());
    expect(steps(node)).toEqual(["in-progress", "not-started"]);
    expect(node.props.completed).toBe(false);
    expect(node).toContainText("Sign in to Foxhound");
  });

  it("moves to confirm once a sign-in has asked", async () => {
    const node = await view(unlinked("d@example.com"));
    expect(steps(node)).toEqual(["complete", "in-progress"]);
    expect(bannerWords(node.find(Banner))).toContain("d@example.com asked to link");
  });

  it("confirms from the step, and checks again on request", async () => {
    const calls = mockBackend({
      status: [{ body: unlinked() }, { body: unlinked("d@example.com") }],
    });
    const { wrapper, update } = render(<Onboarding {...getMockContextProps()} />);
    await settle(update);
    button(wrapper, "signed in")!.trigger("onPress");
    await settle(update);
    expect(calls.map((c) => c.path)).toEqual(["status", "status"]);
    expect(button(wrapper, "Confirm")!.props.href).toBe(APPROVE_URL);
    // Back from approving on foxhoundapp.com, the step confirms by itself.
    mockBackend({ status: [{ body: unlinked("d@example.com") }], confirm: [{ body: linked }] });
    const back = render(<Onboarding {...backFromApproving({ code: "co_1", verifier: "ve_1" })} />);
    await settle(back.update);
    expect(back.wrapper.find(OnboardingView)!.props.completed).toBe(true);
  });

  it("completes once linked", async () => {
    const node = await view(linked);
    expect(steps(node)).toEqual(["complete", "complete"]);
    expect(node.props.completed).toBe(true);
  });

  it("shows a refusal as the step's error", async () => {
    const node = await view({ error: "not_configured" }, 503);
    expect(node.props.error).toMatch("isn't ready");
  });
});
