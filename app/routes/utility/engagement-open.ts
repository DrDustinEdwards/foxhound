import { logEvent } from "@dustinedwards/site-runtime/log";

import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { classifyEngagementRequest } from "~/lib/engagement/agents";
import { pixelResponse } from "~/lib/engagement/pixel";
import { recordOpen } from "~/lib/engagement/record";
import { verifyEngagementToken } from "~/lib/engagement/token";

import type { Route } from "./+types/engagement-open";

// Records an open from a person (Intelligence only, never billing), idempotent per step. The pixel is ALWAYS returned, so nothing about validity leaks.

export async function loader({ params, request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const payload = await verifyEngagementToken(env, params.token);
  if (payload && payload.kind === "open") {
    // A tracking write must never fail the pixel response.
    const source = classifyEngagementRequest(request, "open");
    try {
      const result = await recordOpen(env, payload, source);
      if (!result.recorded) console.debug("engagement open skipped:", result.reason);
    } catch (err) {
      // A lost open must be seen. The step id traces it; the token stays out.

      logEvent(
        "engagement_open_failed",
        { stepId: payload.stepId, error: err },
        { level: "error" },
      );
    }
  }
  return pixelResponse();
}
