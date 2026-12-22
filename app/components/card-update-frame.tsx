import type { ReactNode } from "react";

import "capsomer/panel.css";
import "~/site-header.css";

/** The page's frame: Capsomer's panel through its HTML contract, body only, because the React Panel always draws an
 *  h2 header band and this page's one heading must be its h1. The merchant's name stands where a brand would, and
 *  Foxhound is the small print. */
export function CardUpdateFrame({
  merchantName,
  title,
  subtitle,
  children,
}: {
  merchantName?: string | null;
  title: string;
  subtitle?: string;
  children: ReactNode;
}) {
  return (
    <main className="fh-card-update">
      <div className="fh-cap" data-cap-site="foxhound" data-family="amber" data-card-update="">
        <section className="cap-panel">
          <div className="cap-panel-body">
            {merchantName ? <p className="fh-card-update-from fh-text">{merchantName}</p> : null}
            <div className="fh-card-update-head">
              <h1 className="fh-title fh-medium fh-text">{title}</h1>
              {subtitle ? <p className="fh-small fh-quiet">{subtitle}</p> : null}
            </div>
            {children}
          </div>
        </section>
        <p className="fh-card-update-by fh-small fh-quiet">Powered by Foxhound</p>
      </div>
    </main>
  );
}
