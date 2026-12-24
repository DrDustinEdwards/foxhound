import type { ReactNode } from "react";
import { PageHead } from "capsomer/react/page-head";
import "capsomer/page-head.css";

/** Every console page's column and Capsomer page head, so each page's head sits in the same place. The shell owns the page's one <main>, so this is a plain wrapper. `lead` sits under the head; a page with no `title` draws its own heading. `width` is Capsomer's: "narrow" for a form or a single record. */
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
  return (
    <div className="fh-console-page cap-admin-page" data-width={width}>
      {title === undefined ? null : (
        <div className="fh-mb-6">
          <PageHead title={title} actions={actions} />
          {lead}
        </div>
      )}
      {children}
    </div>
  );
}
