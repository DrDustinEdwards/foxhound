// AES-256-GCM for connected-account Stripe tokens at rest (site-runtime secret-box, keyed by ENCRYPTION_KEY*).
//
// Rotating the key: set ENCRYPTION_KEYS_OLD to the current "id:hex", then a new ENCRYPTION_KEY and
// ENCRYPTION_KEY_ID; re-encrypt the stored values (key-rotation.server.ts) until every writer reports zero failures;
// then wait 30 minutes and drop ENCRYPTION_KEYS_OLD. Each ciphertext names its key id, so old rows still read during
// the move. The wait is for a Stripe App install still being linked: its sealed tokens (stripe_app_link_claims,
// stripe_app_held_installs) are not re-encrypted, and live at most CLAIM_MAX_AGE_MS (claims.server.ts).

import {
  keyIdOf,
  keyringFromEnv,
  open,
  reseal,
  seal,
  type Keyring,
} from "@dustinedwards/site-runtime/secret-box";

export { keyIdOf, type Keyring };

/** Throws on anything malformed. */
export function loadKeyring(env: Env): Keyring {
  return keyringFromEnv(env);
}

/** Returns `v1:keyId:ivHex:cipherHex`, under the ACTIVE key. */
export function encryptToken(env: Env, plaintext: string): Promise<string> {
  return seal(loadKeyring(env), plaintext);
}

/** Throws on malformed input and on an unresolvable key id. */
export function decryptToken(env: Env, encrypted: string): Promise<string> {
  return open(loadKeyring(env), encrypted);
}

/** Null when already on the ACTIVE key. */
export function reencryptToken(env: Env, encrypted: string): Promise<string | null> {
  return reseal(loadKeyring(env), encrypted);
}
