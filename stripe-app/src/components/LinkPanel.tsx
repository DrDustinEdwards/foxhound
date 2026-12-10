import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import { Banner, Box, Button, Inline, Link, Spinner } from "@stripe/ui-extension-sdk/ui";
import type { ReactNode } from "react";

import type { FoxhoundError, FoxhoundStatus } from "../lib/foxhound";
import { useFoxhound } from "../lib/useFoxhound";

type Unlinked = Extract<FoxhoundStatus, { linked: false }>;
type Linked = Extract<FoxhoundStatus, { linked: true }>;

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
    case "not_owner":
      return "Only the account's owner can approve, signed in to Stripe as the user who linked Foxhound.";
    case "approve_failed":
      return error.reason ?? "Foxhound couldn't submit this response.";
    default:
      return "Foxhound couldn't be reached. Try again in a moment.";
  }
}

interface Props {
  status: Unlinked;
  onConfirm: () => void;
  onRefresh: () => void;
  /** A check the person asked for is under way. */
  checking: boolean;
  /** The person's last check found no sign-in yet. */
  checkedEmpty: boolean;
  confirming: boolean;
  confirmError: FoxhoundError | null;
}

/** Linking, in the app: sign in on foxhoundapp.com and approve the app in Stripe, which only records a request, then
 *  confirm it here, after seeing whose sign-in asked. */
export function LinkPanel({
  status,
  onConfirm,
  onRefresh,
  checking,
  checkedEmpty,
  confirming,
  confirmError,
}: Props) {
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
            <Link href={status.linkUrl} target="_blank" external>
              Not me, start over
            </Link>
          </Inline>
        </Box>
      ) : (
        <Box css={{ stack: "y", rowGap: "small" }}>
          <Box>
            Sign in to Foxhound, or create an account, to link this Stripe account. Then come back
            here to confirm.
          </Box>
          <Inline css={{ columnGap: "small" }}>
            <Link href={status.linkUrl} target="_blank" external>
              Sign in to Foxhound
            </Link>
            <Button onPress={onRefresh} pending={checking}>
              {"I've signed in"}
            </Button>
          </Inline>
          <Box css={{ color: "secondary" }}>
            {checkedEmpty
              ? "Foxhound hasn't seen your sign-in yet. Finish it in the other tab; Confirm will appear here."
              : "Once you've signed in, Confirm appears here by itself."}
          </Box>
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

/** A view's body by link state: a spinner, the refusal, the way to link, or once linked what the view shows. */
export function LinkGate({
  context,
  linked,
}: {
  context: ExtensionContextValue;
  linked: (status: Linked) => ReactNode;
}) {
  const { state, check, checking, checkedEmpty, confirm, confirming, confirmError } =
    useFoxhound(context);
  if (state.kind === "loading") return <Spinner />;
  if (state.kind === "failed")
    return <Banner type="critical" title={refusalMessage(state.error)} />;
  if (state.status.linked) return linked(state.status);
  return (
    <LinkPanel
      status={state.status}
      onConfirm={() => void confirm()}
      onRefresh={() => void check()}
      checking={checking}
      checkedEmpty={checkedEmpty}
      confirming={confirming}
      confirmError={confirmError}
    />
  );
}
