import "capsomer/button.css";
import "capsomer/panel.css";
import { Button } from "capsomer/react/button";
import { Panel } from "capsomer/react/panel";
import { ButtonLink } from "capsomer/react/link";
import { data, Form, redirect } from "react-router";

import { ACCOUNT_SWITCH_URL } from "~/components/nav/account-switcher";
import { authContext } from "~/lib/auth/context";
import { safeOpenTarget } from "~/lib/nav/open-path";
import { noindexMeta } from "~/lib/seo/noindex";

import type { Route } from "./+types/open";

// /open?account=<id>&to=<path>: where a link about one account lands (app/lib/nav/open-path.ts). On that account
// already, it goes straight to the page. On another of the person's accounts, it names the account and offers the
// switch, which is a POST (a loader changes nothing), and the switch comes back here and goes on. An account the
// person does not belong to is a 404 that names who is signed in and how to get there, the same page as for an
// account that does not exist, so it tells nothing about the account.

export const meta = noindexMeta("Open in Foxhound");

export function loader({ request, context }: Route.LoaderArgs) {
  const auth = context.get(authContext);
  const params = new URL(request.url).searchParams;
  const to = safeOpenTarget(params.get("to"));
  const accountId = params.get("account");
  if (!accountId || accountId === auth.activeAccountId) return redirect(to);
  const target = auth.memberships.find((m) => m.accountId === accountId);
  if (!target) return data({ kind: "elsewhere" as const, email: auth.email }, { status: 404 });
  return {
    kind: "switch" as const,
    accountId,
    accountName: target.accountName,
    activeName: auth.membership.accountName,
  };
}

export default function Open({ loaderData }: Route.ComponentProps) {
  if (loaderData.kind === "elsewhere") {
    return (
      <div className="fh-welcome">
        <Panel title="This page isn't in your accounts">
          <p className="fh-small fh-quiet">
            You&apos;re signed in as {loaderData.email}, and the link is for a Foxhound account this
            sign-in doesn&apos;t belong to. If you linked Foxhound in Stripe with another sign-in,
            sign out and sign in with that one. Otherwise ask an owner of that account to invite
            you.
          </p>
          <div className="fh-mt-4 fh-inline-row">
            <Form method="post" action="/logout">
              <Button type="submit" variant="primary">
                Sign out
              </Button>
            </Form>
            <ButtonLink href="/console">Go to your dashboard</ButtonLink>
          </div>
        </Panel>
      </div>
    );
  }
  const name = loaderData.accountName ?? "your other account";
  return (
    <div className="fh-welcome">
      <Panel title="This page is in another of your accounts">
        <p className="fh-small fh-quiet">
          You are on {loaderData.activeName ?? "one account"}, and the page you opened belongs to{" "}
          {name}.
        </p>
        <form method="post" action={ACCOUNT_SWITCH_URL} className="fh-mt-4">
          <input type="hidden" name="accountId" value={loaderData.accountId} />
          <Button type="submit" variant="primary">
            Switch to {name} and open it
          </Button>
        </form>
      </Panel>
    </div>
  );
}
