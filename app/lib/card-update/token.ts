import { CARD_UPDATE_TOKEN_MAX_AGE_MS } from "~/lib/constants";
import { readSignedToken, signToken } from "@dustinedwards/site-runtime/signed-token";
import { linkKeys } from "~/lib/http/signed-token";

// Stateless HMAC token for /p/:token: integrity, not secrecy (the payload carries only ids).

/**
 * Exactly one target id each: `verifyCardUpdateToken` refuses none or more than one.
 */
export interface CardUpdateTokenPayload {
  /** Recovery mode. */
  failedPaymentId?: string;
  /** Alert mode. */
  expiringCardAlertId?: string;
  /** Resubscribe mode. */
  winBackSequenceId?: string;
  /** Which win-back step's email carried this link. */
  winBackStepNumber?: number;
  accountId: string;
  /** Epoch ms the token was issued, for expiry. */
  iat: number;
}

export async function signCardUpdateToken(
  env: Env,
  payload: Omit<CardUpdateTokenPayload, "iat">,
): Promise<string> {
  const full: CardUpdateTokenPayload = { ...payload, iat: Date.now() };
  return signToken(linkKeys(env), full);
}

export async function verifyCardUpdateToken(
  env: Env,
  token: string,
): Promise<CardUpdateTokenPayload | null> {
  const parsed = (await readSignedToken(linkKeys(env), token)) as CardUpdateTokenPayload | null;
  if (!parsed) return null;
  const targets = [
    parsed.failedPaymentId,
    parsed.expiringCardAlertId,
    parsed.winBackSequenceId,
  ].filter(Boolean).length;
  if (targets !== 1 || !parsed.accountId || typeof parsed.iat !== "number") {
    return null;
  }
  if (parsed.winBackSequenceId && typeof parsed.winBackStepNumber !== "number") {
    return null;
  }
  if (Date.now() - parsed.iat > CARD_UPDATE_TOKEN_MAX_AGE_MS) return null;
  return parsed;
}
