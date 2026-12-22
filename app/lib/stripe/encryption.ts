// AES-256-GCM encryption for connected-account Stripe tokens at rest, by site-runtime's secret-box
// bound to Foxhound's ENCRYPTION_KEY* names; a decrypted token is never logged.
//
// Rotating the key: set ENCRYPTION_KEYS_OLD to the current "id:hex", then a new ENCRYPTION_KEY and
// ENCRYPTION_KEY_ID; re-encrypt the stored values (key-rotation.server.ts) until every writer reports
// zero failures; then drop ENCRYPTION_KEYS_OLD. Each ciphertext names its key id, so rows on the old
// key still read during the move.

import {
  keyIdOf,
  keyringFromEnv,
  open,
  reseal,
  seal,
  type Keyring,
} from "@dustinedwards/site-runtime/secret-box";

export { keyIdOf, type Keyring };

/** The keyring from env (ENCRYPTION_KEY, ENCRYPTION_KEY_ID, ENCRYPTION_KEYS_OLD).
 *  Throws LOUDLY on anything malformed. */
export function loadKeyring(env: Env): Keyring {
  return keyringFromEnv(env);
}

/** Encrypt a token under the ACTIVE key. Returns `v1:keyId:ivHex:cipherHex`.
 *  The plaintext is never logged. */
export function encryptToken(env: Env, plaintext: string): Promise<string> {
  return seal(loadKeyring(env), plaintext);
}

/** Decrypt a token produced by encryptToken. Throws on malformed input and on an unresolvable key id. */
export function decryptToken(env: Env, encrypted: string): Promise<string> {
  return open(loadKeyring(env), encrypted);
}

/** Re-encrypt one stored value onto the ACTIVE key; null when already there. */
export function reencryptToken(env: Env, encrypted: string): Promise<string | null> {
  return reseal(loadKeyring(env), encrypted);
}
