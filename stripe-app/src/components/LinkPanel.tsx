import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import { Banner, Box, Button, Inline, Link, Spinner, TextField } from "@stripe/ui-extension-sdk/ui";
import { useState, type ReactNode } from "react";

import type { FoxhoundError, FoxhoundStatus } from "../lib/foxhound";
import { useFoxhound } from "../lib/useFoxhound";

type Unlinked = Extract<FoxhoundStatus, { linked: false }>;
type Linked = Extract<FoxhoundStatus, { linked: true }>;

export const OWNER_ONLY =
  "Only the account's owner can approve, signed in to Stripe as the user who linked Foxhound.";

/** What a refusal means to the person, in plain words. */
export function refusalMessage(error: FoxhoundError): string {
  switch (error.code) {
    case "not_configured":
      return "Foxhound isn't ready to link accounts yet. Try again later.";
    case "no_pending_link":
      return "That request has expired. Sign in to Foxhound again to make a new one.";
    case "wrong_code":
      return "That code doesn't match. Check the code on foxhoundapp.com and try again.";
    case "code_locked":
      return "Too many wrong codes. Sign in to Foxhound again to get a new one.";
    case "link_refused":
      if (error.reason === "held_elsewhere")
        return "This Stripe account is already linked to another Foxhound account.";
      if (error.reason === "test_account")
        return "A live Stripe account can't be linked to a Foxhound test account. Switch to your own Foxhound account, then sign in again.";
      return "Foxhound couldn't link this account. Sign in again, as an owner of the Foxhound account.";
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

interface Props {
  status: Unlinked;
  /** The hook's actions and flags: checking is a check the person asked for under way, checkedEmpty that their
   *  last check found no sign-in yet. */
  link: Omit<ReturnType<typeof useFoxhound>, "state">;
}

/** The code as the backend takes it: its digits, whatever spaces it was typed or pasted with. */
const digitsOf = (typed: string) => typed.replace(/\D/g, "");
const CODE_LENGTH = 6;

/** Linking, in the app: sign in on foxhoundapp.com and approve the app in Stripe, which only records a request, then
 *  confirm it here with the code that page shows, after seeing whose sign-in asked. The code is what makes the
 *  person confirming the person who asked. */
export function LinkPanel({ status, link }: Props) {
  const { check, checking, checkedEmpty, confirm, confirming, confirmError } = link;
  const [code, setCode] = useState("");
  return (
    <Box css={{ stack: "y", rowGap: "medium" }}>
      {confirmError ? <Banner type="critical" title={refusalMessage(confirmError)} /> : null}
      {status.pendingEmail ? (
        <Box css={{ stack: "y", rowGap: "small" }}>
          <Banner
            title="Confirm the link"
            description={`${status.pendingEmail} asked to link this Stripe account to Foxhound. If that's you, type the 6-digit code foxhoundapp.com is showing you.`}
          />
          <TextField
            label="Code from foxhoundapp.com"
            placeholder="123 456"
            autoComplete="one-time-code"
            maxLength={12}
            onChange={(event) => setCode(digitsOf(event.target.value))}
          />
          <Inline css={{ columnGap: "small" }}>
            <Button
              type="primary"
              onPress={() => void confirm(code)}
              pending={confirming}
              disabled={code.length !== CODE_LENGTH}
            >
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
            <Button onPress={() => void check()} pending={checking}>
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
          This is test data. Its Foxhound account sends no emails and bills nothing.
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
  const { state, ...link } = useFoxhound(context);
  if (state.kind === "loading") return <Spinner />;
  if (state.kind === "failed")
    return <Banner type="critical" title={refusalMessage(state.error)} />;
  if (state.status.linked) return linked(state.status);
  return <LinkPanel status={state.status} link={link} />;
}
