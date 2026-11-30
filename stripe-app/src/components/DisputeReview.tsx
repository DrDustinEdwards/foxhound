import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import { Banner, Box, Button, FocusView, Inline, Link } from "@stripe/ui-extension-sdk/ui";
import { useState } from "react";

import {
  FOXHOUND_ORIGIN,
  FoxhoundError,
  approveDispute,
  fetchDispute,
  type PanelDispute,
} from "../lib/foxhound";
import type { PanelDisputeReview } from "../../../app/lib/stripe-app/panel-types";
import { Fetched } from "./Fetched";
import { refusalMessage } from "./LinkPanel";

/** A dispute's "Review response" button, opening its saved evidence in a focused drawer where the owner approves it. */
export function DisputeReview({
  context,
  dispute,
}: {
  context: ExtensionContextValue;
  dispute: PanelDispute;
}) {
  const [shown, setShown] = useState(false);
  return (
    <>
      <Button onPress={() => setShown(true)}>Review response</Button>
      <FocusView title="Dispute response" shown={shown} setShown={setShown}>
        {shown ? (
          <Fetched context={context} load={(c) => fetchDispute(c, dispute.id)}>
            {(review) => <ReviewBody context={context} initial={review} />}
          </Fetched>
        ) : null}
      </FocusView>
    </>
  );
}

type Step = "review" | "confirm" | "submitting";

/** The evidence as it will be submitted, then Approve and submit, which asks once more because it can't be undone. */
function ReviewBody({
  context,
  initial,
}: {
  context: ExtensionContextValue;
  initial: PanelDisputeReview;
}) {
  const [review, setReview] = useState(initial);
  const [step, setStep] = useState<Step>("review");
  const [error, setError] = useState<FoxhoundError | null>(null);
  const submit = async () => {
    setStep("submitting");
    setError(null);
    try {
      setReview(await approveDispute(context, review.dispute.id));
    } catch (err) {
      setError(err instanceof FoxhoundError ? err : new FoxhoundError("network"));
    }
    setStep("review");
  };
  const open = `${FOXHOUND_ORIGIN}${review.dispute.path}`;
  return (
    <Box css={{ stack: "y", rowGap: "large" }}>
      <Box css={{ font: "bodyEmphasized" }}>{review.dispute.stateLabel}</Box>
      <Box css={{ stack: "y", rowGap: "small" }}>
        <Box css={{ font: "heading" }}>Written response</Box>
        <Box>{review.narrative || "No written response saved yet."}</Box>
      </Box>
      {review.fields.length > 0 ? (
        <Box css={{ stack: "y", rowGap: "xsmall" }}>
          <Box css={{ font: "heading" }}>Evidence</Box>
          {review.fields.map((f) => (
            <Box key={f.label}>
              <Inline css={{ font: "bodyEmphasized" }}>{f.label}:</Inline> {f.value}
            </Box>
          ))}
        </Box>
      ) : null}
      {review.files.length > 0 ? (
        <Box css={{ stack: "y", rowGap: "xsmall" }}>
          <Box css={{ font: "heading" }}>Files</Box>
          {review.files.map((name) => (
            <Box key={name}>{name}</Box>
          ))}
        </Box>
      ) : null}
      {error ? (
        <Banner type="critical" title="Not submitted" description={refusalMessage(error)} />
      ) : null}
      {review.canApprove ? (
        step === "review" ? (
          <Button type="primary" onPress={() => setStep("confirm")}>
            Approve and submit
          </Button>
        ) : (
          <Box css={{ stack: "y", rowGap: "small" }}>
            <Banner
              type="caution"
              title="Submit this response to Stripe?"
              description="Stripe gets the evidence above, and it can't be changed after."
            />
            <Inline css={{ stack: "x", columnGap: "small" }}>
              <Button type="primary" onPress={() => void submit()} pending={step === "submitting"}>
                Submit to Stripe
              </Button>
              <Button onPress={() => setStep("review")} disabled={step === "submitting"}>
                Cancel
              </Button>
            </Inline>
          </Box>
        )
      ) : review.approvable ? (
        <Box css={{ color: "secondary" }}>
          Only the account&apos;s owner can approve, signed in to Stripe as the user who linked
          Foxhound.
        </Box>
      ) : null}
      <Link href={open} target="_blank" external>
        Edit in Foxhound
      </Link>
    </Box>
  );
}
