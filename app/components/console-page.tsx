import type { ReactNode } from "react";
import { PageHead } from "capsomer/react/page-head";
import "capsomer/page-head.css";

/** Every console page's column and Capsomer page head, so each page's head sits in the same place. The shell owns the page's one <main>, so this is a plain wrapper. `lead` sits under the head; a page with no `title` draws its own heading. */
export function ConsolePage({
  title,
  actions,
  lead,
  children,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  lead?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="fh-console-page cap-admin-page" data-width="page">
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
