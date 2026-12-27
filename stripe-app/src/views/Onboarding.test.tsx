import { getMockContextProps, render } from "@stripe/ui-extension-sdk/testing";
import { OnboardingView, SignInView } from "@stripe/ui-extension-sdk/ui";

import {
  APPROVE_URL,
  backFromApproving,
  linked,
  mockBackend,
  settle,
  signInView,
  unlinked,
} from "../test-helpers";
import Onboarding from "./Onboarding";

async function view(body: unknown, status = 200) {
  mockBackend({ status: [{ status, body }] });
  const { wrapper, update } = render(<Onboarding {...getMockContextProps()} />);
  await settle(update);
  return wrapper;
}

const steps = (node: { props: { tasks: { title: string; status?: string }[] } }) =>
  node.props.tasks.map((t) => [t.title, t.status]);

describe("the onboarding view", () => {
  it("holds Stripe's sign-in view while unlinked: sign in first, then Confirm once a sign-in has asked", async () => {
    const step = (await view(unlinked())).find(OnboardingView)!;
    expect(step.props.completed).toBe(false);
    expect(step.find(SignInView)!.props.primaryAction!.label).toBe("Sign in");
    const asked = signInView(await view(unlinked("d@example.com")));
    expect(asked.props.description).toContain("d@example.com asked to link");
    expect(asked.props.primaryAction!.href).toBe(APPROVE_URL);
  });

  it("names the real steps while loading, and completes once linked, also straight back from approving", async () => {
    mockBackend({ status: [{ body: linked }] });
    const { wrapper, update } = render(<Onboarding {...getMockContextProps()} />);
    const loading = wrapper.find(OnboardingView)!;
    expect(loading.props.pending).toBe(true);
    expect(steps(loading)).toEqual([
      ["Sign in on foxhoundapp.com and approve Foxhound on Stripe", "in-progress"],
    ]);
    await settle(update);
    const done = wrapper.find(OnboardingView)!;
    expect(done.props.completed).toBe(true);
    expect(steps(done).map(([, s]) => s)).toEqual(["complete"]);

    mockBackend({ status: [{ body: unlinked("d@example.com") }], confirm: [{ body: linked }] });
    const back = render(<Onboarding {...backFromApproving({ code: "co_1", verifier: "ve_1" })} />);
    await settle(back.update);
    expect(back.wrapper.find(OnboardingView)!.props.completed).toBe(true);
  });

  it("shows a refusal as the step's error", async () => {
    const node = (await view({ error: "not_configured" }, 503)).find(OnboardingView)!;
    expect(node.props.error).toMatch("isn't ready");
  });
});
