import type { ReactNode } from "react";
import { PageHead } from "capsomer/react/page-head";
import { Time } from "capsomer/react/time";
import "capsomer/page-head.css";
import { useStaleReadAt } from "~/lib/use-read-at";

/** Every console page's column and Capsomer page head, so each page's head sits in the same place: the title at the left, the actions at the right on its line. The shell owns the page's one <main>, so this is a plain wrapper. `lead` sits under the head; a page with no `title` draws its own heading. `width` is Capsomer's: "narrow" for a form or a single record. In a tab left open, "Updated ..." shows over the title once the data is a minute old; it takes no room of its own, so nothing moves when it appears. */
export function ConsolePage({
  title,
  actions,
  lead,
  width = "page",
  children,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  lead?: ReactNode;
  width?: "page" | "narrow";
  children: ReactNode;
}) {
  const staleReadAt = useStaleReadAt();
  return (
    <div className="fh-console-page cap-admin-page" data-width={width}>
      {title === undefined ? null : (
        <div className="fh-console-head">
          {staleReadAt === null ? null : (
            <p className="fh-console-stale fh-tiny fh-quiet">
              Updated <Time at={staleReadAt} />
            </p>
          )}
          <PageHead title={title} actions={actions} />
          {lead}
        </div>
      )}
      {children}
    </div>
  );
}
