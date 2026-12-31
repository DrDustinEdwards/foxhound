import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { pixelResponse } from "~/lib/engagement/pixel";
import { recordHoneypot } from "~/lib/engagement/record";
import { verifyEngagementToken } from "~/lib/engagement/token";

import type { Route } from "./+types/engagement-honeypot";

// Every dunning email carries one invisible link here, so a fetch is a scanner following every link (SafeLinks, Proofpoint present a full browser user agent). It marks the clicks made within minutes of it suspect, so the scanner's fetch of the REAL link cannot bill the merchant.
// IT ANSWERS EXACTLY LIKE THE PIXEL: anything distinguishable would tell a scanner which link is the trap. NO BOT CLASSIFICATION: every fetch counts.

export async function loader({ params, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const payload = await verifyEngagementToken(env, params.token);
  // A bad token answers identically, so it is no probe oracle.
  if (!payload || payload.kind !== "honeypot") return pixelResponse();

  await recordHoneypot(env, payload);
  return pixelResponse();
}
