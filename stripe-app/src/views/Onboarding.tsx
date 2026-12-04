import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import { OnboardingView } from "@stripe/ui-extension-sdk/ui";

import { refusalMessage, LinkPanel } from "../components/LinkPanel";
import { useFoxhound } from "../lib/useFoxhound";

type TaskStatus = "not-started" | "in-progress" | "complete";

/** onboarding: the two steps to link Foxhound, shown right after install. Stripe closes it once linked. */
const Onboarding = (context: ExtensionContextValue) => {
  const { state, check, checking, checkedEmpty, confirm, confirming, confirmError } =
    useFoxhound(context);
  const status = state.kind === "ready" ? state.status : null;
  const linked = status?.linked === true;
  const asked = linked || (status?.linked === false && status.pendingEmail !== null);
  const signIn: TaskStatus = asked ? "complete" : "in-progress";
  const confirmStep: TaskStatus = linked ? "complete" : asked ? "in-progress" : "not-started";

  return (
    <OnboardingView
      title="Link Foxhound"
      description="Foxhound recovers failed payments and drafts dispute responses for you to approve."
      completed={linked}
      pending={state.kind === "loading"}
      error={state.kind === "failed" ? refusalMessage(state.error) : undefined}
      tasks={[
        { title: "Sign in to Foxhound", status: signIn },
        { title: "Confirm the link here", status: confirmStep },
      ]}
    >
      {status && !status.linked ? (
        <LinkPanel
          status={status}
          onConfirm={() => void confirm()}
          onRefresh={() => void check()}
          checking={checking}
          checkedEmpty={checkedEmpty}
          confirming={confirming}
          confirmError={confirmError}
        />
      ) : null}
    </OnboardingView>
  );
};

export default Onboarding;
