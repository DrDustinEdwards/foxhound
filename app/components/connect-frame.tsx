import type { ReactNode } from "react";
import "~/auth.css";

// The card the connect pages share: /connect and /stripe-app/authorize. One centered Capsomer panel in Foxhound's
// amber family.

export function ConnectFrame({ children }: { children: ReactNode }) {
  return (
    <div className="fh-connect-page">
      <div
        className="fh-connect-card fh-cap"
        data-cap-site="foxhound"
        data-family="amber"
        data-connect=""
      >
        <section className="cap-panel">
          <div className="cap-panel-body">
            <div>{children}</div>
          </div>
        </section>
      </div>
    </div>
  );
}

export function ConnectHeading({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <>
      <h1
        className={`${subtitle ? "fh-auth-title-sub" : "fh-auth-title"} fh-title fh-semibold fh-text`}
      >
        {title}
      </h1>
      {subtitle ? <p className="fh-auth-lede fh-small fh-quiet">{subtitle}</p> : null}
    </>
  );
}
