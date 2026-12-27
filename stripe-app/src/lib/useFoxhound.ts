import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import { createOAuthState } from "@stripe/ui-extension-sdk/oauth";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  asError,
  authorizeUrl,
  callerKey,
  confirmLink,
  fetchStatus,
  FoxhoundError,
} from "./foxhound";
import type { PanelStatus } from "../../../app/lib/stripe-app/panel-types";

type FoxhoundState =
  | { kind: "loading" }
  | { kind: "ready"; status: PanelStatus }
  | { kind: "failed"; error: FoxhoundError };

/** While an unlinked panel waits for a sign-in on foxhoundapp.com, it checks this often, for this long, so Confirm
 *  shows up by itself. */
export const WAIT_POLL_MS = 4_000;
export const WAIT_POLL_LIMIT_MS = 15 * 60_000;

/** The account's link status, with the check a person asks for and the way to confirm: approveUrl opens
 *  foxhoundapp.com for the person who asked to approve, and when the Dashboard brings them back with the answer
 *  (oauthContext) the link is confirmed by itself. On a linked account the same round trip says which Stripe user an
 *  owner is, so they can approve disputes here. A refused confirm leaves the last status and reports why in
 *  confirmError. */
export function useFoxhound(context: ExtensionContextValue) {
  const [state, setState] = useState<FoxhoundState>({ kind: "loading" });
  const [confirming, setConfirming] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [confirmError, setConfirmError] = useState<FoxhoundError | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkedEmpty, setCheckedEmpty] = useState(false);
  // The Dashboard may hand a new context object on each render; the calls follow who and where, not the object.
  const latest = useRef(context);
  useEffect(() => {
    latest.current = context;
  });
  const key = callerKey(context);

  /** Reads the status into state; answers it, or null when the read failed. */
  const refresh = useCallback(async () => {
    try {
      const status = await fetchStatus(latest.current);
      setState({ kind: "ready", status });
      return status;
    } catch (err) {
      setState({ kind: "failed", error: asError(err) });
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key names the caller; latest holds its context.
  }, [key]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Waiting for a sign-in: check quietly until one asks. A failed check leaves the panel as it is.
  const waiting = state.kind === "ready" && !state.status.linked && !state.status.pendingEmail;
  useEffect(() => {
    if (!waiting) return;
    let left = WAIT_POLL_LIMIT_MS / WAIT_POLL_MS;
    const timer = setInterval(() => {
      left -= 1;
      if (left <= 0) clearInterval(timer);
      fetchStatus(latest.current).then(
        (status) => {
          if (status.linked || status.pendingEmail) setState({ kind: "ready", status });
        },
        () => undefined,
      );
    }, WAIT_POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, key]);

  /** The person says they've signed in: check now, and say so if Foxhound hasn't seen it yet. */
  const check = useCallback(async () => {
    setChecking(true);
    setCheckedEmpty(false);
    const status = await refresh();
    setCheckedEmpty(status !== null && !status.linked && !status.pendingEmail);
    setChecking(false);
  }, [refresh]);

  /** Confirm the waiting request with the code from foxhoundapp.com. */
  const confirm = useCallback(
    async (proof: { code: string; verifier: string }) => {
      setConfirming(true);
      setConfirmError(null);
      try {
        setState({ kind: "ready", status: await confirmLink(latest.current, proof) });
        setConfirmed(true);
      } catch (err) {
        setConfirmError(asError(err));
        await refresh();
      } finally {
        setConfirming(false);
      }
    },
    [refresh],
  );

  // A fresh PKCE pair for each caller: the Dashboard keeps its verifier, and hands it back with the code.
  const [approveUrl, setApproveUrl] = useState<string | null>(null);
  // The link is built from the latest caller, so a pair that lands after the caller changed is still theirs.
  useEffect(() => {
    void createOAuthState().then((pkce) => setApproveUrl(authorizeUrl(latest.current, pkce)));
  }, [key]);

  // Back from foxhoundapp.com: confirm with the answer, once. A person who canceled there is told so.
  const { code, verifier, error } = context.oauthContext ?? {};
  const answered = useRef<string | null>(null);
  useEffect(() => {
    if (!code || !verifier || answered.current === code) return;
    answered.current = code;
    void confirm({ code, verifier });
  }, [code, verifier, confirm]);
  const canceled = error && !code ? new FoxhoundError("access_denied") : null;

  return {
    state,
    check,
    checking,
    checkedEmpty,
    approveUrl,
    confirming,
    confirmed,
    confirmError: confirmError ?? canceled,
  };
}
