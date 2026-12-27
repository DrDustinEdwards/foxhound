import type { ReactNode } from "react";
import "~/auth.css";

// The column the connect pages share: /connect and /stripe-app/authorize, under the site header. Not AuthCard, which
// loads the sign-in client code. The wrapper puts the parts in Capsomer's amber family with Foxhound's neutrals (.fh-cap).

export function ConnectFrame({ children }: { children: ReactNode }) {
  return (
    <div className="fh-connect-page">
      <div
        className="fh-connect-card fh-cap"
        data-cap-site="foxhound"
        data-family="amber"
        data-connect=""
      >
        {children}
      </div>
    </div>
  );
}
