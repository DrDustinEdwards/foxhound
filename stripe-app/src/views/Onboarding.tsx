import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import { OnboardingView } from "@stripe/ui-extension-sdk/ui";

import { refusalMessage, LinkSignIn } from "../components/LinkPanel";
import { useFoxhound } from "../lib/useFoxhound";

/** onboarding: shown right after install. Stripe takes only an OnboardingView at this view's root
 *  (docs.stripe.com/stripe-apps/component-hierarchy-constraints), so while the account is not linked the sign-in view
 *  is the step inside it. Stripe closes the view once linked. */
const Onboarding = (context: ExtensionContextValue) => {
  const { state, ...link } = useFoxhound(context);
  const linked = state.kind === "ready" && state.status.linked;
  return (
    <OnboardingView
      title="Link Foxhound"
      description="Foxhound recovers failed payments and drafts dispute responses for you to approve."
      completed={linked}
      pending={state.kind === "loading"}
      error={state.kind === "failed" ? refusalMessage(state.error) : undefined}
      tasks={[
        {
          title: "Sign in on foxhoundapp.com and approve Foxhound on Stripe",
          status: linked ? "complete" : "in-progress",
        },
      ]}
    >
      {state.kind === "ready" && !state.status.linked ? (
        <LinkSignIn context={context} status={state.status} link={link} />
      ) : null}
    </OnboardingView>
  );
};

export default Onboarding;
