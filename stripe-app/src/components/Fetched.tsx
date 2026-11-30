import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import { Banner, Spinner } from "@stripe/ui-extension-sdk/ui";
import { useEffect, useState, type ReactNode } from "react";

import { FoxhoundError } from "../lib/foxhound";
import { refusalMessage } from "./LinkPanel";

type Loaded<T> =
  | { kind: "loading" }
  | { kind: "ready"; data: T }
  | { kind: "failed"; error: FoxhoundError };

interface Props<T> {
  context: ExtensionContextValue;
  load: (context: ExtensionContextValue) => Promise<T>;
  children: (data: T) => ReactNode;
}

/** One backend read for a linked account, made once per caller and object: a spinner, then what it shows, or the
 *  refusal in a caution banner so the link state above it stays. */
export function Fetched<T>({ context, load, children }: Props<T>) {
  const [loaded, setLoaded] = useState<Loaded<T>>({ kind: "loading" });
  const key = [
    context.environment.mode,
    context.userContext.id,
    context.userContext.account.id,
    context.environment.objectContext?.id ?? "",
  ].join(":");

  useEffect(() => {
    load(context).then(
      (data) => setLoaded({ kind: "ready", data }),
      (err: unknown) =>
        setLoaded({
          kind: "failed",
          error: err instanceof FoxhoundError ? err : new FoxhoundError("unreachable"),
        }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key names the caller and object; a new context object for the same ones is no new read.
  }, [key]);

  if (loaded.kind === "loading") return <Spinner />;
  if (loaded.kind === "failed")
    return <Banner type="caution" title={refusalMessage(loaded.error)} />;
  return children(loaded.data);
}
