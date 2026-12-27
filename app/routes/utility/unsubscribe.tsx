import { PRIVATE_PAGE_HEADERS, UNCACHED } from "@dustinedwards/site-runtime/edge-cache";
import { Button } from "capsomer/react/button";
import { ResultPage } from "capsomer/react/status-mark";
import { Form, useActionData, useNavigation } from "react-router";

import "capsomer/button.css";
import "capsomer/panel.css";
import "capsomer/status-mark.css";
// Capsomer's tokens and the amber family, imported so the page is whole under any layout.
import "~/site-header.css";

import { Header } from "~/components/header";
import { Wordmark } from "~/components/wordmark";
import { eq } from "drizzle-orm";
import { accounts, getDb, stripeConnections } from "~/db";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { RATE_LIMIT_UNSUBSCRIBE } from "~/lib/http/rate-limit-buckets";
import { primaryConnectionValue, senderNameOrAccountName } from "~/lib/stripe/connections.server";
import { recordDigestUnsubscribe, recordUnsubscribe } from "~/lib/email/suppression";
import {
  verifyUnsubscribeToken,
  type UnsubscribeTokenPayload,
} from "~/lib/email/unsubscribe-token";
import { isIpWithinRateLimit } from "~/lib/http/rate-limit";

import type { Route } from "./+types/unsubscribe";
import { readForm } from "@dustinedwards/site-runtime/body";
import { BODY_MAX_BYTES } from "~/lib/http/body";
import "~/auth.css";

// Hydrates: root.tsx renders <Scripts/> only for a route that says so.
export const handle = { hydrate: true, privatePage: true };

export function meta() {
  return [{ title: "Unsubscribe - Foxhound" }];
}

// Token-bearing, so never cacheable by a shared intermediary.
export const headers = () => PRIVATE_PAGE_HEADERS;

// CAN-SPAM one-click unsubscribe (/u/:token), also the RFC 8058 List-Unsubscribe-Post target. The signed token is verified before anything runs. It opts out of the token's account only, so the page names whose mail stops.
// ONLY A POST WRITES: mail scanners and link previews fetch every link, and a write on GET unsubscribed customers who never clicked.
// No auth: the visitor is a merchant's customer. Account scope comes from the signed token, never a query param.

// Rate limited per IP in middleware, so a throttled request gets a plain 429 and reaches no loader. The RFC 8058 POST is not limited: a mail client's one-click must not be refused for sharing an IP.
export const middleware: Route.MiddlewareFunction[] = [
  async ({ request, context }, next) => {
    if (request.method === "POST") return next();
    const { env } = context.get(cloudflareContext);
    const allowed = await isIpWithinRateLimit(env, request, "unsubscribe", RATE_LIMIT_UNSUBSCRIBE);
    if (!allowed) {
      return new Response("Too many requests", {
        status: 429,
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": UNCACHED },
      });
    }
    return next();
  },
];

type LoaderState =
  | { state: "invalid" }
  // `sender` is the merchant whose emails stop; null for a digest link, or an account with no name.
  | { state: "confirm"; sender: string | null }
  | { state: "changed" }
  | { state: "done"; sender: string | null }
  | { state: "already"; email: string; sender: string | null };

/** A digest token switches off the account's weekly digest and writes no opt-out, so the merchant's notices carry on; "changed" when the digest no longer goes to that address. */
async function follow(env: Env, payload: UnsubscribeTokenPayload): Promise<LoaderState> {
  const outcome =
    payload.list === "digest"
      ? await recordDigestUnsubscribe(env, payload)
      : await recordUnsubscribe(env, payload);
  if (outcome === "changed") return { state: "changed" };
  const sender = await senderOf(env, payload);
  return outcome === "already"
    ? { state: "already", email: payload.email, sender }
    : { state: "done", sender };
}

/** The merchant's name, as the emails this link came in are signed. */
async function senderOf(env: Env, payload: UnsubscribeTokenPayload): Promise<string | null> {
  if (payload.list === "digest") return null;
  const [row] = await getDb(env)
    .select({
      name: senderNameOrAccountName(
        primaryConnectionValue<string>(stripeConnections.senderName, accounts.id),
        accounts.name,
      ),
    })
    .from(accounts)
    .where(eq(accounts.id, payload.accountId))
    .limit(1);
  return row?.name ?? null;
}

// GET writes nothing, so a scanner or preview unsubscribes nobody.
export async function loader({ params, context }: Route.LoaderArgs): Promise<LoaderState> {
  const { env } = context.get(cloudflareContext);
  const payload = await verifyUnsubscribeToken(env, params.token);
  return payload
    ? { state: "confirm", sender: await senderOf(env, payload) }
    : { state: "invalid" };
}

/** Tells the page's own POST from a mail client's. */
const CONFIRM_FIELD = "confirm";

// A mail client's one-click gets a bare 200 whether the token was good or not, so validity never leaks to it.
export async function action({
  params,
  context,
  request,
}: Route.ActionArgs): Promise<Response | LoaderState> {
  const { env } = context.get(cloudflareContext);
  const token = params.token;
  const fromPage =
    (await readForm(request, BODY_MAX_BYTES).catch(() => null))?.get(CONFIRM_FIELD) === "1";
  const payload = await verifyUnsubscribeToken(env, token);
  const outcome: LoaderState = payload ? await follow(env, payload) : { state: "invalid" };
  return fromPage ? outcome : new Response(null, { status: 200 });
}

function message(data: LoaderState): string {
  switch (data.state) {
    // A digest link for an address the account no longer uses has expired.
    case "invalid":
    case "changed":
      return "This unsubscribe link is invalid or has expired.";
    case "confirm":
      return data.sender
        ? `Confirm to stop receiving these emails from ${data.sender}.`
        : "Confirm to stop receiving these emails.";
    case "already":
      return data.sender
        ? `${data.email} is already unsubscribed from ${data.sender}.`
        : `${data.email} is already unsubscribed.`;
    case "done":
      return data.sender
        ? `You've been unsubscribed. You won't receive any more of these emails from ${data.sender}.`
        : "You've been unsubscribed. You won't receive any more of these emails.";
  }
}

const HEADING: Record<LoaderState["state"], string> = {
  invalid: "Unsubscribe Link Not Valid",
  confirm: "Unsubscribe",
  changed: "Unsubscribe Link Not Valid",
  already: "Already Unsubscribed",
  done: "Unsubscribed",
};

export default function Unsubscribe({ loaderData }: Route.ComponentProps) {
  const posted = useActionData<typeof action>();
  const busy = useNavigation().state !== "idle";
  // The confirm's outcome once posted, else the link's own state.
  const state: LoaderState = posted && !(posted instanceof Response) ? posted : loaderData;
  const confirming = state.state === "confirm";
  const tone = state.state === "done" || state.state === "already" ? "ok" : "crit";
  return (
    <div className="fh-unsubscribe">
      <Header isAuthenticated={false} />
      <div className="fh-unsubscribe-main fh-cap" data-cap-site="foxhound" data-family="amber">
        <ResultPage
          title={HEADING[state.state]}
          titleHidden
          tone={confirming ? undefined : tone}
          brand={<Wordmark size="title" />}
          actions={
            <>
              {confirming ? (
                <Form method="post">
                  <input type="hidden" name={CONFIRM_FIELD} value="1" />
                  <Button type="submit" variant="primary" pending={busy}>
                    Unsubscribe
                  </Button>
                </Form>
              ) : null}
              {/* Capsomer's --target keeps the 13px line a 24px target (WCAG 2.2, 2.5.8). */}
              <a href="/" className="fh-target-link fh-small">
                Return to Foxhound
              </a>
            </>
          }
        >
          {message(state)}
        </ResultPage>
      </div>
    </div>
  );
}
