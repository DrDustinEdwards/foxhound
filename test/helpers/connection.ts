import type { ConnectionCredential } from "~/lib/stripe/connection-client";

/** A website Connect OAuth connection holding `token` (the encrypted value), as the cron and dispute paths load it. */
export function oauthConnection(token: string | null = "iv:cipher"): ConnectionCredential {
  return { kind: "oauth", stripeUserId: "acct_test", stripeAccessToken: token, livemode: true };
}
