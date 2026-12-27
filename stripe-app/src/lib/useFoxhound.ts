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

/** An unlinked panel waiting for a sign-in polls, so Confirm shows up by itself. */
export const WAIT_POLL_MS = 4_000;
export const WAIT_POLL_LIMIT_MS = 15 * 60_000;

/** approveUrl opens foxhoundapp.com; coming back with oauthContext confirms the link. On a linked account the same
 *  round trip says which Stripe user an owner is, so they can approve disputes. A refused confirm keeps the last
 *  status and sets confirmError. */
export function useFoxhound(context: ExtensionContextValue) {
  const [state, setState] = useState<FoxhoundState>({ kind: "loading" });
  const [confirming, setConfirming] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [confirmError, setConfirmError] = useState<FoxhoundError | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkedEmpty, setCheckedEmpty] = useState(false);
  // Calls follow who and where, not the context object, which may be new each render.
  const latest = useRef(context);
  useEffect(() => {
    latest.current = context;
  });
  const key = callerKey(context);

  /** Null when the read failed. */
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

  // A failed check leaves the panel as it is.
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

  /** Check now, and say so if Foxhound has not seen the sign-in yet. */
  const check = useCallback(async () => {
    setChecking(true);
    setCheckedEmpty(false);
    const status = await refresh();
    setCheckedEmpty(status !== null && !status.linked && !status.pendingEmail);
    setChecking(false);
  }, [refresh]);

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

  // A fresh PKCE pair per caller: the Dashboard keeps the verifier and returns it with the code.
  // The URL is built from the latest caller, so a late pair is still theirs.
  const [approveUrl, setApproveUrl] = useState<string | null>(null);
  useEffect(() => {
    void createOAuthState().then((pkce) => setApproveUrl(authorizeUrl(latest.current, pkce)));
  }, [key]);

  // Confirm once; a cancel there is reported.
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
