import { PRIVATE_PAGE_HEADERS, UNCACHED } from "@dustinedwards/site-runtime/edge-cache";
import { Button } from "capsomer/react/button";
import { ResultPage } from "capsomer/react/status-mark";
import { Form, useActionData, useNavigation } from "react-router";

import "capsomer/button.css";
import "capsomer/panel.css";
import "capsomer/status-mark.css";
// Capsomer's tokens and the amber family (capbase layer), which the panel, the status tones and the focus ring read. The site header loads the same file; importing it here keeps the page whole under any layout.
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

// Hydrates: this page has client logic (root.tsx renders <Scripts/> only for a route that says so).
export const handle = { hydrate: true, privatePage: true };

export function meta() {
  return [{ title: "Unsubscribe - Foxhound" }];
}

// Per-recipient and token-bearing, so never cacheable by a shared intermediary (robots.txt is only advisory).
export const headers = () => PRIVATE_PAGE_HEADERS;

// CAN-SPAM one-click unsubscribe (/u/:token), also the RFC 8058 List-Unsubscribe-Post target (send.ts). The signed
// token (app/lib/email/unsubscribe-token.ts) is verified before anything runs, so a tampered link renders "invalid",
// never a stack trace. A valid one writes one email_opt_outs row for the token's account, which every later send
// from that account is gated on (dispatch.ts); no other merchant's mail is touched, so the page names whose it stops.
// ONLY A POST WRITES. A GET verifies the token and shows a confirm button: mail security scanners and link previews fetch every link in a message, and a write on GET unsubscribed customers who never clicked. The button posts back to this URL; so does a mail client's RFC 8058 one-click request.
// No auth: the visitor is a merchant's customer. Account scope comes from the signed token, never a query param.

// Limit: 10 requests per 60 seconds per IP, else a plain-text 429 "Too many requests", checked before the token is looked at. Middleware rather than the loader so the answer is that plain response, not the error page, and so neither the root loader nor the suppression write runs for a throttled request. The RFC 8058 POST is not limited: a mail client's one-click request must not be refused for sharing an IP.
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

/** Follow one valid link. A customer token opts the address out of that merchant's email. A digest token switches off that account's weekly digest and writes no opt-out, so the merchant's notices carry on; "changed" when the account no longer mails the digest to that address. */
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

// GET: verify the link and offer the confirm button. Writes nothing, so a
// scanner or a preview that fetches the link unsubscribes nobody.
export async function loader({ params, context }: Route.LoaderArgs): Promise<LoaderState> {
  const { env } = context.get(cloudflareContext);
  const payload = await verifyUnsubscribeToken(env, params.token);
  return payload
    ? { state: "confirm", sender: await senderOf(env, payload) }
    : { state: "invalid" };
}

/** The confirm button's field, which tells the page's own POST from a mail client's. */
const CONFIRM_FIELD = "confirm";

// POST: the page's confirm button, or the RFC 8058 one-click List-Unsubscribe-Post request. Both write the opt-out. The button gets the page's outcome back; a mail client only needs a 200 and no page, whether the token was good or not, so token validity never leaks to it. The first confirm reads "unsubscribed", any later one "already unsubscribed".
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
    // A digest link for an address the account no longer uses has expired, and nothing was switched off.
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
  invalid: "Unsubscribe link not valid",
  confirm: "Unsubscribe",
  changed: "Unsubscribe link not valid",
  already: "Already unsubscribed",
  done: "Unsubscribed",
};

export default function Unsubscribe({ loaderData }: Route.ComponentProps) {
  const posted = useActionData<typeof action>();
  const busy = useNavigation().state !== "idle";
  // The confirm's outcome once the button posted, else the link's own state.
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
              {/* A small text link. Its box is Capsomer's minimum target height
                  (--target), so the 13px line is still a 24px target (WCAG 2.2, 2.5.8). */}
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
