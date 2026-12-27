import { logEvent } from "@dustinedwards/site-runtime/log";

import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { classifyEngagementRequest } from "~/lib/engagement/agents";
import { recordClick } from "~/lib/engagement/record";
import { verifyEngagementToken } from "~/lib/engagement/token";

import type { Route } from "./+types/engagement-click";

// Records an idempotent click (the email_engaged attribution signal) and redirects. Only http(s) destinations, so it is no open redirect to other schemes.

function isSafeUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

// Built by hand because Response.redirect() headers are immutable. A cached 302 would leave later clicks unrecorded.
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
  // The guard decides whether the billable signal is WRITTEN, never what the caller receives: bot and customer get the same 302.
  const source = classifyEngagementRequest(request, "click");

  // Never block the customer's redirect on a tracking write.
  try {
    const result = await recordClick(env, payload, source);
    if (!result.recorded) {
      // Debug: a skipped click is expected traffic.
      console.debug("engagement click skipped:", result.reason);
    }
  } catch (err) {
    // A lost attribution signal must be seen. The step id traces it; the token and URL stay out.
    logEvent("engagement_click_failed", { stepId: payload.stepId, error: err }, { level: "error" });
  }
  return noStoreRedirect(payload.url);
}
