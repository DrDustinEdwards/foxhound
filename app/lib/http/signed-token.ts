// Keys for the emailed links (/p/, /u/, /e/): the first present key signs, every key verifies. EMAIL_TOKEN_KEY
// keeps ENCRYPTION_KEY (Stripe tokens) from also being a link HMAC key; until it is set, ENCRYPTION_KEY signs.
// ENCRYPTION_KEY can leave this list once the longest-lived links signed with it have aged out.

export function linkKeys(
  env: Pick<Env, "EMAIL_TOKEN_KEY" | "ENCRYPTION_KEY">,
): (string | undefined)[] {
  return [env.EMAIL_TOKEN_KEY, env.ENCRYPTION_KEY];
}
