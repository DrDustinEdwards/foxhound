import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import { useCallback, useEffect, useRef, useState } from "react";

import { confirmLink, fetchStatus, FoxhoundError, type FoxhoundStatus } from "./foxhound";

export type FoxhoundState =
  | { kind: "loading" }
  | { kind: "ready"; status: FoxhoundStatus }
  | { kind: "failed"; error: FoxhoundError };

/** While an unlinked panel waits for a sign-in on foxhoundapp.com, it checks this often, for this long, so Confirm
 *  shows up by itself. */
export const WAIT_POLL_MS = 4_000;
export const WAIT_POLL_LIMIT_MS = 15 * 60_000;

const asError = (err: unknown) =>
  err instanceof FoxhoundError ? err : new FoxhoundError("unreachable");

/** The account's link status, with a refresh and the confirm action. A refused confirm leaves the last status and
 *  reports why in confirmError. */
export function useFoxhound(context: ExtensionContextValue) {
  const [state, setState] = useState<FoxhoundState>({ kind: "loading" });
  const [confirming, setConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState<FoxhoundError | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkedEmpty, setCheckedEmpty] = useState(false);
  // The Dashboard may hand a new context object on each render; the calls follow who and where, not the object.
  const latest = useRef(context);
  useEffect(() => {
    latest.current = context;
  });
  const key = `${context.environment.mode}:${context.userContext.id}:${context.userContext.account.id}`;

  const refresh = useCallback(async () => {
    try {
      setState({ kind: "ready", status: await fetchStatus(latest.current) });
    } catch (err) {
      setState({ kind: "failed", error: asError(err) });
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
    try {
      const status = await fetchStatus(latest.current);
      setState({ kind: "ready", status });
      setCheckedEmpty(!status.linked && !status.pendingEmail);
    } catch (err) {
      setState({ kind: "failed", error: asError(err) });
    } finally {
      setChecking(false);
    }
  }, []);

  const confirm = useCallback(async () => {
    setConfirming(true);
    setConfirmError(null);
    try {
      setState({ kind: "ready", status: await confirmLink(latest.current) });
    } catch (err) {
      setConfirmError(asError(err));
      await refresh();
    } finally {
      setConfirming(false);
    }
  }, [refresh]);

  return { state, refresh, check, checking, checkedEmpty, confirm, confirming, confirmError };
}
