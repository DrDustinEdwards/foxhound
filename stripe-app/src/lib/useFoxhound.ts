import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import { useCallback, useEffect, useRef, useState } from "react";

import { confirmLink, fetchStatus, FoxhoundError, type FoxhoundStatus } from "./foxhound";

export type FoxhoundState =
  | { kind: "loading" }
  | { kind: "ready"; status: FoxhoundStatus }
  | { kind: "failed"; error: FoxhoundError };

const asError = (err: unknown) =>
  err instanceof FoxhoundError ? err : new FoxhoundError("unreachable");

/** The account's link status, with a refresh and the confirm action. A refused confirm leaves the last status and
 *  reports why in confirmError. */
export function useFoxhound(context: ExtensionContextValue) {
  const [state, setState] = useState<FoxhoundState>({ kind: "loading" });
  const [confirming, setConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState<FoxhoundError | null>(null);
  // The Dashboard may hand a new context object on each render; the calls follow who and where, not the object.
  const latest = useRef(context);
  latest.current = context;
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

  return { state, refresh, confirm, confirming, confirmError };
}
