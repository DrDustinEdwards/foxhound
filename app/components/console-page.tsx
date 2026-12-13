import type { ReactNode } from "react";
import { PageHead } from "capsomer/react/page-head";
import "capsomer/page-head.css";

/** A console page in the 1280px column: Capsomer's page head, then the page. The shell owns the page's one <main>, so this is a plain wrapper. `lead` sits under the head. */
export function ConsolePage({
  className,
  title,
  actions,
  lead,
  children,
}: {
  className: string;
  title: ReactNode;
  actions?: ReactNode;
  lead?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={`${className} cap-admin-page`} data-width="page">
      <div className="fh-mb-6">
        <PageHead title={title} actions={actions} />
        {lead}
      </div>
      {children}
    </div>
  );
}
