import { Banner, Box, Button, Inline } from "@stripe/ui-extension-sdk/ui";

import type { FoxhoundError, FoxhoundStatus } from "../lib/foxhound";

type Unlinked = Extract<FoxhoundStatus, { linked: false }>;

/** What a refusal means to the person, in plain words. */
export function refusalMessage(error: FoxhoundError): string {
  switch (error.code) {
    case "not_configured":
      return "Foxhound isn't ready to link accounts yet. Try again later.";
    case "no_pending_link":
      return "That request has expired. Sign in to Foxhound again to make a new one.";
    case "link_refused":
      return error.reason === "held_elsewhere"
        ? "This Stripe account is already linked to another Foxhound account."
        : "Foxhound couldn't link this account. Sign in again, as an owner of the Foxhound account.";
    default:
      return "Foxhound couldn't be reached. Try again in a moment.";
  }
}

interface Props {
  status: Unlinked;
  onConfirm: () => void;
  onRefresh: () => void;
  confirming: boolean;
  confirmError: FoxhoundError | null;
}

/** Linking, in the app: sign in on foxhoundapp.com, which only records a request, then confirm it here, after
 *  seeing whose sign-in asked. */
export function LinkPanel({ status, onConfirm, onRefresh, confirming, confirmError }: Props) {
  return (
    <Box css={{ stack: "y", rowGap: "medium" }}>
      {confirmError ? <Banner type="critical" title={refusalMessage(confirmError)} /> : null}
      {status.pendingEmail ? (
        <Box css={{ stack: "y", rowGap: "small" }}>
          <Banner
            title="Confirm the link"
            description={`${status.pendingEmail} asked to link this Stripe account to Foxhound. Confirm only if that's you or someone on your team.`}
          />
          <Inline css={{ columnGap: "small" }}>
            <Button type="primary" onPress={onConfirm} pending={confirming}>
              Confirm
            </Button>
            <Button href={status.linkUrl} target="_blank">
              Not me, start over
            </Button>
          </Inline>
        </Box>
      ) : (
        <Box css={{ stack: "y", rowGap: "small" }}>
          <Box>
            Sign in to Foxhound, or create an account, to link this Stripe account. Then come back
            here to confirm.
          </Box>
          <Inline css={{ columnGap: "small" }}>
            <Button type="primary" href={status.linkUrl} target="_blank">
              Sign in to Foxhound
            </Button>
            <Button onPress={onRefresh}>{"I've signed in"}</Button>
          </Inline>
        </Box>
      )}
      {status.livemode ? null : (
        <Box css={{ color: "secondary" }}>
          This is a sandbox. Its Foxhound account sends no emails and bills nothing.
        </Box>
      )}
    </Box>
  );
}
