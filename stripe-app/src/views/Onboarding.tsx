import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import { OnboardingView } from "@stripe/ui-extension-sdk/ui";

import { refusalMessage, LinkSignIn } from "../components/LinkPanel";
import { useFoxhound } from "../lib/useFoxhound";

/** onboarding: shown right after install. While the account is not linked, its step is Stripe's sign-in view
 *  (docs.stripe.com/stripe-apps/patterns/onboarding-experience: "use the SignInView component as a step during
 *  onboarding"); Stripe closes the view once linked. */
const Onboarding = (context: ExtensionContextValue) => {
  const { state, ...link } = useFoxhound(context);
  if (state.kind === "ready" && !state.status.linked) {
    return <LinkSignIn context={context} status={state.status} link={link} />;
  }
  const linked = state.kind === "ready";
  return (
    <OnboardingView
      title="Link Foxhound"
      description="Foxhound recovers failed payments and drafts dispute responses for you to approve."
      completed={linked}
      pending={state.kind === "loading"}
      error={state.kind === "failed" ? refusalMessage(state.error) : undefined}
      tasks={[
        {
          title: "Sign in on foxhoundapp.com and approve the install",
          status: linked ? "complete" : "in-progress",
        },
        { title: "Confirm the link here", status: linked ? "complete" : "not-started" },
      ]}
    >
      {null}
    </OnboardingView>
  );
};

export default Onboarding;
