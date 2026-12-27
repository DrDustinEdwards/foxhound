// A Slack incoming-webhook URL is a bearer credential.

import { decryptToken, encryptToken } from "~/lib/stripe/encryption";

/** Sealed, or null to clear. */
export async function sealSlackWebhook(env: Env, url: string | null): Promise<string | null> {
  return url ? encryptToken(env, url) : null;
}

/** Throws on a value it cannot open. */
export async function openSlackWebhook(env: Env, stored: string | null): Promise<string | null> {
  return stored ? decryptToken(env, stored) : null;
}
