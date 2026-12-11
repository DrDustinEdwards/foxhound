import type { ReactNode } from "react";
import "~/auth.css";

// The card the connect pages share: /connect and /stripe-app/authorize. One centered card under the site header, not
// AuthShell, whose own main landmark would sit inside the marketing layout's. It is Capsomer's panel through its HTML
// contract, body only, because the React Panel always draws an h2 header band and these pages' one heading is their
// h1. The wrapper puts the parts in Capsomer's amber family with Foxhound's neutrals (.fh-cap); one inner div holds
// the spacing, so the panel body's own grid gap does not replace it.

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
