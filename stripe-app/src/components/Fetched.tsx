import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import { Banner, Spinner } from "@stripe/ui-extension-sdk/ui";
import { useEffect, useState, type ReactNode } from "react";

import { asError, callerKey, type FoxhoundError } from "../lib/foxhound";
import { refusalMessage } from "./LinkPanel";

type Loaded<T> =
  | { kind: "loading" }
  | { kind: "ready"; data: T }
  | { kind: "failed"; error: FoxhoundError };

export interface FetchedProps<T> {
  context: ExtensionContextValue;
  load: (context: ExtensionContextValue) => Promise<T>;
  children: (data: T) => ReactNode;
}

/** One backend read for a linked account, made once per caller and object: a spinner, then what it shows, or the
 *  refusal in a caution banner so the link state above it stays. */
export function Fetched<T>({ context, load, children }: FetchedProps<T>) {
  const key = `${callerKey(context)}:${context.environment.objectContext?.id ?? ""}`;
  // What was read, kept with whom and what it was read for: a new caller or object shows the spinner again.
  const [held, setHeld] = useState<{ key: string; loaded: Loaded<T> } | null>(null);
  const loaded: Loaded<T> = held?.key === key ? held.loaded : { kind: "loading" };

  useEffect(() => {
    // A late answer about the last caller or object is dropped.
    let current = true;
    load(context).then(
      (data) => current && setHeld({ key, loaded: { kind: "ready", data } }),
      (err: unknown) =>
        current && setHeld({ key, loaded: { kind: "failed", error: asError(err) } }),
    );
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key names the caller and object; a new context object for the same ones is no new read.
  }, [key]);

  if (loaded.kind === "loading") return <Spinner />;
  if (loaded.kind === "failed")
    return <Banner type="caution" title={refusalMessage(loaded.error)} />;
  return children(loaded.data);
}
