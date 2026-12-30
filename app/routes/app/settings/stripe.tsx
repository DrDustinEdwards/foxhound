import { formatDate } from "capsomer/behavior/time";
import { routerRenderLink, ButtonLink } from "capsomer/react/link";
import { useEffect, useId, useState } from "react";
import { data, redirect, useNavigation } from "react-router";
import { Alert } from "capsomer/react/banner";
import { Button } from "capsomer/react/button";
import "capsomer/banner.css";

import { DemoForm } from "~/lib/demo/use-demo-guard";
import { SettingsLayout } from "capsomer/react/settings-row";
import { isOwner } from "~/lib/auth";
import { ADD_ACCOUNT_PATH } from "~/lib/nav/paths";
import { accountPost, accountScope } from "~/lib/auth/context";
import {
  listAccountConnections,
  listConnectionHealth,
  type SettingsConnection,
} from "~/lib/settings/queries.server";
import {
  currentHealthProblems,
  healthProblemLines,
  STRIPE_DASHBOARD_URL,
} from "~/lib/stripe/account-health";
import { disconnectConnection, findLiveConnection } from "~/lib/admin/merchant-cancel.server";
import { deauthorizeConnectedAccount } from "~/lib/stripe/connect";
import {
  disconnectFeedback,
  type DisconnectResult,
} from "~/lib/settings/stripe-disconnect-feedback";

import type { Route } from "./+types/stripe";
import { noindexMeta } from "~/lib/seo/noindex";

import { errorMessage, scrubText } from "@dustinedwards/site-runtime/log";
// Each row's form names its connection (an id-less disconnect would silently pick the primary), the action refuses one the ACTIVE account does not hold, and the write is disconnectConnection, never an agent tool.

export const meta = noindexMeta("Stripe Connections - Foxhound");

// Disconnecting revokes Foxhound's Stripe access for the whole account, so only the owner may.
const OWNER_ONLY = "Only the account owner can do this.";

export async function loader({ context }: Route.LoaderArgs) {
  const { auth, db } = accountScope(context);
  const [connections, health] = await Promise.all([
    listAccountConnections(db, auth.membership.accountId),
    listConnectionHealth(db, auth.membership.accountId),
  ]);
  // The same sentences the notice email sends, for the problems the stored account.updated state shows.
  const warnings = new Map(
    health.map((h) => {
      const problems = currentHealthProblems(h);
      return [h.id, problems.length > 0 ? healthProblemLines(problems, h) : []] as const;
    }),
  );
  return {
    // A disconnected connection is history and no longer counts as the primary.
    connections: connections
      .filter((c) => !c.disconnectedAt)
      .map((c) => ({ ...c, healthWarning: warnings.get(c.id) ?? [] })),
    isOwner: isOwner(auth.membership),
  };
}

export async function action({ request, context }: Route.ActionArgs) {
  const { env, auth, db, accountId, form, intent } = await accountPost(context, request, "_action");

  if (!isOwner(auth.membership)) {
    return data<DisconnectResult>(
      { action: intent, ok: false, error: OWNER_ONLY },
      { status: 403 },
    );
  }

  if (intent !== "disconnect-stripe") {
    return data<DisconnectResult>(
      { action: intent, ok: false, error: "Unknown settings action." },
      { status: 400 },
    );
  }

  const connectionId = String(form.get("connectionId") ?? "").trim();
  if (!connectionId) {
    return data<DisconnectResult>(
      { action: intent, ok: false, error: "Connection is required." },
      { status: 400 },
    );
  }

  let warning: string | undefined;
  try {
    // Scoped to the ACTIVE account: a connection on another account the caller holds is refused like any other.
    const live = await findLiveConnection(db, accountId, connectionId);
    if (!live) {
      return data<DisconnectResult>(
        {
          action: intent,
          ok: false,
          error: "That connection is not on this account.",
        },
        { status: 403 },
      );
    }
    // The revoke runs after the batch commits. The default revoke can throw, which must not read as "could not disconnect", so a throw is turned into a failed revoke.
    const result = await disconnectConnection(env, accountId, live, {
      deauthorize: async (e, stripeUserId) => {
        try {
          return await deauthorizeConnectedAccount(e, stripeUserId);
        } catch (err) {
          console.error(
            "stripe deauthorize threw after the disconnect committed:",
            scrubText(errorMessage(err)),
          );
          return {
            ok: false,
            error: errorMessage(err),
          };
        }
      },
    });
    if (result.deauthorizeError) {
      warning =
        "Disconnected. Revoking access at Stripe did not complete, so check your Stripe dashboard.";
    } else if (live.kind === "app") {
      // Only Stripe can remove an installed app; Foxhound has dropped its own access.
      warning =
        "Disconnected here. The Foxhound app is still installed in your Stripe account: uninstall it in your Stripe dashboard to remove it there.";
    }
  } catch (err) {
    // Carries no form values beyond the id.
    console.error("stripe disconnect failed:", scrubText(errorMessage(err)));
    return data<DisconnectResult>(
      { action: intent, ok: false, error: "Could not disconnect Stripe." },
      { status: 500 },
    );
  }

  if (warning) return data<DisconnectResult>({ action: intent, ok: true, warning });
  return redirect("/settings");
}

/** Null when there is no timestamp. */
function connectedLabel(at: Date | null): string | null {
  return at ? `Connected ${formatDate(at, { style: "medium" })}` : null;
}

type Connection = Pick<SettingsConnection, "id" | "name" | "stripeUserId" | "connectedAt"> & {
  /** Stripe account health sentences. */
  healthWarning?: string[];
};

/** Two presses on the same button element, so focus stays on it. Keep connected hands focus back. */
function StripeSection({
  connections,
  result,
  isOwner,
}: {
  connections: Connection[];
  result?: DisconnectResult;
  isOwner: boolean;
}) {
  const navigation = useNavigation();
  const runningId =
    navigation.state !== "idle" && navigation.formData?.get("_action") === "disconnect-stripe"
      ? String(navigation.formData.get("connectionId") ?? "")
      : null;
  // A new result withdraws the question, without setting state from an effect.
  const [asked, setAsked] = useState<{
    id: string;
    under: DisconnectResult | undefined;
  } | null>(null);
  const confirmingId = asked && asked.under === result ? asked.id : null;
  const ids = useId();
  const buttonId = (id: string) => `${ids}-disconnect-${id}`;
  const feedback = disconnectFeedback(result);

  // `result` is new per submission, so a repeated failure alerts again.
  const alertMessage = feedback?.kind === "alert" ? feedback.message : null;
  useEffect(() => {
    if (alertMessage) window.alert(alertMessage);
  }, [result, alertMessage]);

  const keep = (id: string) => {
    setAsked(null);
    requestAnimationFrame(() => document.getElementById(buttonId(id))?.focus());
  };

  return (
    <section className="cap-panel">
      <div className="cap-panel-body">
        {feedback?.kind === "warning" ? (
          <div className="fh-mb-4">
            <Alert tone="warn">{feedback.message}</Alert>
          </div>
        ) : null}

        {isOwner ? null : (
          <p className="fh-small fh-soft">Only the account owner can add or disconnect accounts.</p>
        )}

        {connections.length === 0 ? (
          <div className="fh-setting-row">
            <p className="fh-small fh-text">No Stripe account connected</p>
            {isOwner ? (
              <ButtonLink href="/connect" variant="primary">
                Connect Stripe
              </ButtonLink>
            ) : null}
          </div>
        ) : (
          <div className="cap-stack" data-gap="4">
            {connections.map((conn) => {
              const isConfirming = confirmingId === conn.id;
              const isDisconnecting = runningId === conn.id;
              const label = conn.name || conn.stripeUserId;
              const connected = connectedLabel(conn.connectedAt);
              return (
                <div key={conn.id} className="cap-panel" data-size="sm">
                  <div className="cap-panel-body">
                    <div className="fh-setting-row">
                      <div>
                        <div className="fh-mb-1 fh-small fh-text">{label}</div>
                        {connected ? <div className="fh-tiny fh-quiet">{connected}</div> : null}
                      </div>
                      {isOwner ? (
                        <div className="cap-cluster" data-gap="3">
                          <DemoForm method="post">
                            <input type="hidden" name="_action" value="disconnect-stripe" />
                            <input type="hidden" name="connectionId" value={conn.id} />
                            <Button
                              id={buttonId(conn.id)}
                              variant={isConfirming ? "danger" : "default"}
                              pending={isDisconnecting}
                              onClick={(e) =>
                                // ALWAYS type="button": React re-renders inside the click,
                                // before the default action, so a type flipped to "submit"
                                // would post on the press that opens the confirm.
                                isConfirming
                                  ? e.currentTarget.form?.requestSubmit()
                                  : setAsked({ id: conn.id, under: result })
                              }
                            >
                              {isDisconnecting
                                ? "Disconnecting..."
                                : isConfirming
                                  ? "Yes, disconnect Stripe"
                                  : "Disconnect Stripe"}
                            </Button>
                          </DemoForm>
                          {isConfirming && !isDisconnecting ? (
                            <Button onClick={() => keep(conn.id)}>Keep connected</Button>
                          ) : null}
                        </div>
                      ) : (
                        <p className="fh-tiny fh-quiet">
                          Only the account owner can disconnect Stripe.
                        </p>
                      )}
                    </div>
                    {conn.healthWarning?.length ? (
                      <div className="fh-mt-4">
                        <Alert
                          tone="warn"
                          title="Your Stripe account needs attention."
                          action={
                            <ButtonLink href={STRIPE_DASHBOARD_URL} away newTab>
                              Open Stripe dashboard
                            </ButtonLink>
                          }
                        >
                          {conn.healthWarning.join(" ")}
                        </Alert>
                      </div>
                    ) : null}
                  </div>
                </div>
              );
            })}
            {isOwner ? (
              <div className="fh-stripe-foot">
                <ButtonLink href={ADD_ACCOUNT_PATH}>Add Stripe account</ButtonLink>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </section>
  );
}

export default function StripeSettings({ loaderData, actionData }: Route.ComponentProps) {
  const { connections, isOwner } = loaderData;
  const result = actionData as DisconnectResult | undefined;

  return (
    <SettingsLayout renderLink={routerRenderLink} title="Stripe Connections">
      <StripeSection connections={connections} result={result} isOwner={isOwner} />
    </SettingsLayout>
  );
}
