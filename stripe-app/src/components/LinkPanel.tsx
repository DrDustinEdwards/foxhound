import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import { Banner, Box, Link, SignInView, Spinner } from "@stripe/ui-extension-sdk/ui";
import { createContext, type ReactNode } from "react";

import type { PanelStatus } from "../../../app/lib/stripe-app/panel-types";
import { BRAND_COLOR, FOXHOUND_ORIGIN, type FoxhoundError } from "../lib/foxhound";
import BrandIcon from "../views/brand_icon.svg";
import { useFoxhound } from "../lib/useFoxhound";

type Unlinked = Extract<PanelStatus, { linked: false }>;
type Linked = Extract<PanelStatus, { linked: true }>;

const OWNER_ONLY = "Only an owner of the Foxhound account can approve.";

/** Where a linked panel's Confirm sends an owner to say which Stripe user they are, or null until Stripe has made the
 *  link's PKCE pair. LinkGate provides it, for a dispute's review deep inside a panel. */
export const ApproveUrl = createContext<string | null>(null);

/** What a refusal means to the person, in plain words. A request that is gone is made again from foxhoundapp.com's
 *  Connect page, never by signing in alone. */
export function refusalMessage(error: FoxhoundError): string {
  switch (error.code) {
    case "not_configured":
      return "Foxhound isn't ready to link accounts yet. Try again later.";
    case "no_pending_link":
      return "That request has expired or was already used. Connect again on foxhoundapp.com to make a new one.";
    case "access_denied":
      return "That was canceled on foxhoundapp.com. Press Confirm to try again.";
    case "wrong_code":
      return "Foxhound couldn't check that approval. Press Confirm to approve again.";
    case "code_locked":
      return "Too many tries. Connect again on foxhoundapp.com to start over.";
    case "link_refused":
      if (error.reason === "held_elsewhere")
        return "This Stripe account is already linked to another Foxhound account.";
      if (error.reason === "test_account")
        return "A live Stripe account can't be linked to a Foxhound test account. On foxhoundapp.com, switch to your live Foxhound account and connect again.";
      return "Foxhound couldn't link this account. On foxhoundapp.com, connect again signed in as an owner of the Foxhound account.";
    case "not_owner":
      return OWNER_ONLY;
    case "not_linked":
      return "This Stripe account is no longer linked to Foxhound. Reload the page to link it again.";
    case "approve_failed":
      return error.reason ?? "Foxhound couldn't submit this response.";
    default:
      return "Foxhound couldn't be reached. Try again in a moment.";
  }
}

/** The same for a linked account, where Confirm is only in a dispute's response. */
function linkedRefusal(error: FoxhoundError): string {
  switch (error.code) {
    case "access_denied":
      return "That was canceled on foxhoundapp.com. To try again, open a dispute's response here and press Confirm.";
    case "no_pending_link":
    case "wrong_code":
    case "code_locked":
      return "Foxhound couldn't check that approval. Open a dispute's response here and press Confirm again.";
    default:
      return refusalMessage(error);
  }
}

/** Where this Dashboard is, as foxhoundapp.com's Connect page names it, and the button there that installs here. */
const PLACES = {
  live: "Connect Stripe",
  test: "Connect Stripe test mode",
  sandbox: "Connect a Stripe sandbox",
} as const;

function placeOf(context: ExtensionContextValue): keyof typeof PLACES {
  if (context.userContext.account.isSandbox) return "sandbox";
  return context.environment.mode === "live" ? "live" : "test";
}

interface Props {
  context: ExtensionContextValue;
  status: Unlinked;
  /** The hook's actions and flags: checking is a check the person asked for under way, checkedEmpty that their
   *  last check found no approved install yet. */
  link: Omit<ReturnType<typeof useFoxhound>, "state">;
}

/** Linking, in the app, on Stripe's sign-in view (docs.stripe.com/stripe-apps/patterns/sign-in): sign in to Foxhound
 *  or sign up, which lands on Connect for this place, and approve the app on Stripe there, which links it. An install
 *  that did not start on Connect only records a request, confirmed here after seeing whose sign-in asked. Confirm opens foxhoundapp.com, where that sign-in approves, and
 *  the Dashboard brings the answer back: it is what makes the person confirming the person who asked. */
export function LinkSignIn({ context, status, link }: Props) {
  const { check, checking, checkedEmpty, approveUrl, confirming, confirmError } = link;
  const place = placeOf(context);
  const connect = `/connect?place=${place}`;
  const connectUrl = `${FOXHOUND_ORIGIN}${connect}`;
  const next = encodeURIComponent(connect);
  const testData = status.livemode
    ? ""
    : " This is test data: its Foxhound account sends no emails and bills nothing.";
  const refusal = confirmError ? (
    <Banner type="critical" title={refusalMessage(confirmError)} />
  ) : null;
  const brand = { brandColor: BRAND_COLOR, brandIcon: BrandIcon };

  if (status.pendingEmail) {
    return (
      <SignInView
        {...brand}
        description={`${status.pendingEmail} asked to link this Stripe account to Foxhound. If that's you, press Confirm and approve on foxhoundapp.com, signed in as ${status.pendingEmail}. The request waits 30 minutes.${testData}`}
        primaryAction={
          approveUrl && !confirming
            ? { label: "Confirm", href: approveUrl, target: "_blank" }
            : undefined
        }
        secondaryAction={{ label: "Not me, start over", href: connectUrl, target: "_blank" }}
        footerContent={
          <Box css={{ stack: "y", rowGap: "small" }}>
            {refusal}
            {confirming || !approveUrl ? <Spinner /> : null}
          </Box>
        }
      />
    );
  }

  return (
    <SignInView
      {...brand}
      description={`Link this Stripe account to Foxhound: sign in to Foxhound or create an account, press ${PLACES[place]}, and approve Foxhound on Stripe.${testData}`}
      primaryAction={{
        label: "Sign in",
        href: `${FOXHOUND_ORIGIN}/login?next=${next}`,
        target: "_blank",
      }}
      secondaryAction={{ label: "I've approved it", onPress: () => void check() }}
      footerContent={
        <Box css={{ stack: "y", rowGap: "small" }}>
          {refusal}
          <Box>
            {"Don't have an account? "}
            <Link href={`${FOXHOUND_ORIGIN}/signup?next=${next}`} target="_blank" external>
              Sign up
            </Link>
          </Box>
          <Box css={{ color: "secondary" }}>
            {checking
              ? "Checking..."
              : checkedEmpty
                ? `Foxhound hasn't received an approved install from this Stripe account yet. On foxhoundapp.com, press ${PLACES[place]} and approve it on Stripe.`
                : "This updates by itself once you've approved Foxhound on Stripe."}
          </Box>
        </Box>
      }
    />
  );
}

/** A view by link state: a spinner, the refusal, the way to link, or once linked what the view shows, each inside the
 *  view's frame, which is given the linked status once there is one. */
export function LinkGate({
  context,
  frame,
  linked,
}: {
  context: ExtensionContextValue;
  frame: (body: ReactNode, status: Linked | null) => ReactNode;
  linked: (status: Linked) => ReactNode;
}) {
  const { state, ...link } = useFoxhound(context);
  if (state.kind === "loading") return frame(<Spinner />, null);
  if (state.kind === "failed")
    return frame(<Banner type="critical" title={refusalMessage(state.error)} />, null);
  if (state.status.linked) {
    return frame(
      <ApproveUrl.Provider value={link.approveUrl}>
        <Box css={{ stack: "y", rowGap: "medium" }}>
          {link.confirmError ? (
            <Banner type="critical" title={linkedRefusal(link.confirmError)} />
          ) : link.confirming ? (
            <Spinner />
          ) : link.confirmed ? (
            <Banner
              type="default"
              title="Confirmed"
              description="An owner can now approve disputes here."
            />
          ) : null}
          {linked(state.status)}
        </Box>
      </ApproveUrl.Provider>,
      state.status,
    );
  }
  // Stripe's sign-in view stands in for the view's own frame while the account is not linked.
  return <LinkSignIn context={context} status={state.status} link={link} />;
}
