import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import { Banner, Box, Button, FocusView, Inline, Link, Spinner } from "@stripe/ui-extension-sdk/ui";
import { useContext, useState } from "react";

import {
  FOXHOUND_ORIGIN,
  asError,
  approveDispute,
  fetchDispute,
  type FoxhoundError,
} from "../lib/foxhound";
import type { PanelDispute, PanelDisputeReview } from "../../../app/lib/stripe-app/panel-types";
import { Fetched } from "./Fetched";
import { ApproveUrl, refusalMessage } from "./LinkPanel";

/** A dispute's "Review response" button, opening its saved evidence in a focused drawer where the owner approves it. */
export function DisputeReview({
  context,
  dispute,
  onSubmitted,
}: {
  context: ExtensionContextValue;
  dispute: PanelDispute;
  /** The dispute as it stands after a submission, for the line under the button to show it at once. */
  onSubmitted: (dispute: PanelDispute) => void;
}) {
  const [shown, setShown] = useState(false);
  return (
    <>
      <Button onPress={() => setShown(true)}>Review response</Button>
      <FocusView title="Dispute Response" shown={shown} setShown={setShown}>
        {shown ? (
          <Fetched context={context} load={(c) => fetchDispute(c, dispute.id)}>
            {(review) => (
              <ReviewBody context={context} initial={review} onSubmitted={onSubmitted} />
            )}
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
  onSubmitted,
}: {
  context: ExtensionContextValue;
  initial: PanelDisputeReview;
  onSubmitted: (dispute: PanelDispute) => void;
}) {
  const [review, setReview] = useState(initial);
  const [step, setStep] = useState<Step>("review");
  const [error, setError] = useState<FoxhoundError | null>(null);
  const submit = async () => {
    setStep("submitting");
    setError(null);
    try {
      const done = await approveDispute(context, review.dispute.id);
      setReview(done);
      onSubmitted(done.dispute);
    } catch (err) {
      setError(asError(err));
    }
    setStep("review");
  };
  const approveUrl = useContext(ApproveUrl);
  const open = `${FOXHOUND_ORIGIN}${review.dispute.path}`;
  return (
    <Box css={{ stack: "y", rowGap: "large" }}>
      <Box css={{ font: "bodyEmphasized" }}>{review.dispute.stateLabel}</Box>
      <Box css={{ stack: "y", rowGap: "small" }}>
        <Box css={{ font: "heading" }}>Written Response</Box>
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
        <Box css={{ stack: "y", rowGap: "small" }}>
          <Box>
            To approve dispute responses here, confirm once on foxhoundapp.com that you are an owner
            of this Foxhound account. Then open this response again.
          </Box>
          {approveUrl ? (
            <Button type="primary" href={approveUrl} target="_blank">
              Confirm
            </Button>
          ) : (
            <Spinner />
          )}
        </Box>
      ) : null}
      <Link href={open} target="_blank" external>
        {review.approvable ? "Edit in Foxhound" : "Open in Foxhound"}
      </Link>
    </Box>
  );
}
