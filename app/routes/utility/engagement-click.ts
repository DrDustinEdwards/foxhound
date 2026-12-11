import { logEvent } from "@dustinedwards/site-runtime/log";

import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { classifyEngagementRequest } from "~/lib/engagement/agents";
import { recordClick } from "~/lib/engagement/record";
import { verifyEngagementToken } from "~/lib/engagement/token";

import type { Route } from "./+types/engagement-click";

// Engagement click redirect (/e/c/:token). A verified token records an idempotent click (sets the email_engaged attribution signal on the step) and redirects to the encoded destination. Only http(s) destinations are honored, so the redirect can't be abused as an open redirect to other schemes.

function isSafeUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

// Built by hand because Response.redirect() returns immutable headers. A 302 is cacheable under heuristic freshness,
// and a cached redirect never reaches this loader, so every later click on the same URL would go unrecorded.
function noStoreRedirect(url: string): Response {
  return new Response(null, {
    status: 302,
    headers: {
      Location: url,
      "Cache-Control": "no-store, no-cache, must-revalidate, private",
    },
  });
}

export async function loader({ params, request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const fallback = env.BETTER_AUTH_URL || "/";
  const payload = await verifyEngagementToken(env, params.token);

  if (!payload || payload.kind !== "click" || !payload.url || !isSafeUrl(payload.url)) {
    return noStoreRedirect(fallback);
  }
  // THE REDIRECT IS IDENTICAL EITHER WAY. The guard decides whether the billable signal is WRITTEN, never what the caller receives: a bot and a customer get the same 302 to the same destination, so nothing here is a challenge, a fingerprint or a cost to a real click.
  const source = classifyEngagementRequest(request, "click");

  // Best-effort: never block the customer's redirect on a tracking write.
  try {
    const result = await recordClick(env, payload, source);
    if (!result.recorded) {
      // Debug level: a skipped click is expected traffic, not an incident.
      console.debug("engagement click skipped:", result.reason);
    }
  } catch (err) {
    // Still best-effort for the customer, who gets the same response, but a failed write loses an attribution signal, so it must be seen, not swallowed. The step id is enough to trace it; the token and URL stay out.
    logEvent("engagement_click_failed", { stepId: payload.stepId, error: err }, { level: "error" });
  }
  return noStoreRedirect(payload.url);
}
