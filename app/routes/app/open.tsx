import "capsomer/button.css";
import "capsomer/panel.css";
import { Button } from "capsomer/react/button";
import { Panel } from "capsomer/react/panel";
import { redirect } from "react-router";

import { ACCOUNT_SWITCH_URL } from "~/components/nav/account-switcher";
import { authContext } from "~/lib/auth/context";
import { safeOpenTarget } from "~/lib/nav/open-path";
import { noindexMeta } from "~/lib/seo/meta";

import type { Route } from "./+types/open";

// /open?account=<id>&to=<path>: where a link about one account lands (app/lib/nav/open-path.ts). On that account
// already, it goes straight to the page. On another of the person's accounts, it names the account and offers the
// switch, which is a POST (a loader changes nothing), and the switch comes back here and goes on. An account the
// person does not belong to is a 404, the same answer as an account that does not exist.

export const meta = noindexMeta("Open in Foxhound");

export function loader({ request, context }: Route.LoaderArgs) {
  const auth = context.get(authContext);
  const params = new URL(request.url).searchParams;
  const to = safeOpenTarget(params.get("to"));
  const accountId = params.get("account");
  if (!accountId || accountId === auth.activeAccountId) return redirect(to);
  const target = auth.memberships.find((m) => m.accountId === accountId);
  if (!target) throw new Response("Not Found", { status: 404 });
  return {
    accountId,
    accountName: target.accountName,
    activeName: auth.membership.accountName,
  };
}

export default function Open({ loaderData }: Route.ComponentProps) {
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
