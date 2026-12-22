import { errorMessage, logEvent } from "@dustinedwards/site-runtime/log";
import { and, eq, isNotNull, isNull } from "drizzle-orm";

import { accounts, type Db, getDb, stripeConnections } from "~/db";
import { appOrigin } from "~/lib/app-origin";
import { processEmailJob } from "~/lib/email/dispatch";
import {
  createDomainIdentity,
  deleteDomainIdentity,
  domainVerification,
  type SesConfig,
  sesConfig,
} from "~/lib/email/ses";
import { isUniqueConstraintError } from "~/lib/money/serializer";
import { activePrimaryConnectionWhere } from "~/lib/stripe/connections.server";

import {
  NO_SENDER_DOMAIN,
  parseSenderAddress,
  SENDER_DOMAIN_UNAVAILABLE,
  type SenderDomainStatus,
  type SenderDomainView,
} from "./sender-domain";

// A merchant's own sending address. Adding one CLAIMS its domain: one claim per domain (a unique index), and a DKIM key
// made for that claim alone, so only DNS records published for this claim verify it. Records a former holder left
// behind, or published for someone else's claim, never do.
//
// WHEN VERIFICATION IS LOST the mail goes from Foxhound's address instead of being held: a recovery email is worth
// sending only while the payment can still be saved, and Foxhound's address is what the merchant used before. The
// merchant is emailed once, and the address comes back by itself when the record does.

/** An unverified claim older than this no longer keeps the domain from another account. */
const PENDING_CLAIM_MS = 7 * 24 * 60 * 60 * 1000;

const LOST_TEMPLATE = "sender_domain_lost";

const claimColumns = {
  id: stripeConnections.id,
  accountId: stripeConnections.accountId,
  domain: stripeConnections.senderDomain,
  address: stripeConnections.senderAddress,
  selector: stripeConnections.senderDkimSelector,
  publicKey: stripeConnections.senderDkimPublicKey,
  status: stripeConnections.senderDomainStatus,
  claimedAt: stripeConnections.senderDomainClaimedAt,
  disconnectedAt: stripeConnections.disconnectedAt,
};

interface Claim {
  id: string;
  accountId: string;
  domain: string;
  address: string;
  selector: string;
  publicKey: string;
  status: SenderDomainStatus;
}

type Row = { [K in keyof Claim]: Claim[K] | null };

/** The row's claim, or null when it holds none. */
function claimOf(row: Row | undefined): Claim | null {
  return row?.selector && row.domain && row.address && row.publicKey && row.status
    ? (row as Claim)
    : null;
}

async function primaryConnection(db: Db, accountId: string) {
  const [row] = await db
    .select(claimColumns)
    .from(stripeConnections)
    .where(activePrimaryConnectionWhere(accountId))
    .limit(1);
  return row;
}

/** This claim's row, and only while it still holds this claim. */
const heldBy = (claim: { id: string; selector: string | null }) =>
  and(
    eq(stripeConnections.id, claim.id),
    claim.selector === null
      ? isNull(stripeConnections.senderDkimSelector)
      : eq(stripeConnections.senderDkimSelector, claim.selector),
  );

export async function readSenderDomain(
  db: Db,
  accountId: string,
): Promise<SenderDomainView | null> {
  const claim = claimOf(await primaryConnection(db, accountId));
  return (
    claim && {
      address: claim.address,
      status: claim.status,
      recordName: `${claim.selector}._domainkey.${claim.domain}`,
      recordValue: `p=${claim.publicKey}`,
    }
  );
}

export type SenderDomainResult =
  | { ok: true; status: SenderDomainStatus | null }
  | { ok: false; error: string };

const refuse = (error: string): SenderDomainResult => ({ ok: false, error });

const TAKEN = "That domain is already in use on another Foxhound account.";

const base64 = (bytes: ArrayBuffer) => Buffer.from(bytes).toString("base64");

/** A 2048-bit RSA pair, the most SES takes, as the bare base64 it and the DNS record want. */
async function dkimKeyPair() {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const [privateKey, publicKey] = await Promise.all([
    crypto.subtle.exportKey("pkcs8", pair.privateKey),
    crypto.subtle.exportKey("spki", pair.publicKey),
  ]);
  return { privateKey: base64(privateKey), publicKey: base64(publicKey) };
}

/** Claim the address's domain for the account's primary connection and register it with SES. */
export async function addSenderDomain(
  env: Env,
  accountId: string,
  value: unknown,
  now: Date,
): Promise<SenderDomainResult> {
  const config = sesConfig(env);
  if (!config) return refuse(SENDER_DOMAIN_UNAVAILABLE);
  const parsed = parseSenderAddress(value);
  if (!parsed.ok) return parsed;
  const { address, domain } = parsed;

  const db = getDb(env);
  const own = await primaryConnection(db, accountId);
  if (!own) return refuse("Connect Stripe before adding a sending address.");
  if (own.selector) return refuse("Remove the current sending address before adding another.");

  const [holder] = await db
    .select(claimColumns)
    .from(stripeConnections)
    .where(
      and(
        eq(stripeConnections.senderDomain, domain),
        isNotNull(stripeConnections.senderDkimSelector),
      ),
    )
    .limit(1);
  if (holder) {
    const expired =
      holder.status === "pending" &&
      (holder.claimedAt?.getTime() ?? 0) < now.getTime() - PENDING_CLAIM_MS;
    if (holder.accountId !== accountId && !holder.disconnectedAt && !expired) return refuse(TAKEN);
    await db.update(stripeConnections).set(NO_SENDER_DOMAIN).where(heldBy(holder));
  }

  const selector = `fh${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const { privateKey, publicKey } = await dkimKeyPair();
  // The claim is written before SES is called: the unique index decides a race, and the loser never touches SES.
  try {
    const claimed = await db
      .update(stripeConnections)
      .set({
        senderDomain: domain,
        senderAddress: address,
        senderDkimSelector: selector,
        senderDkimPublicKey: publicKey,
        senderDomainStatus: "pending",
        senderDomainClaimedAt: now,
      })
      .where(heldBy(own))
      .returning({ id: stripeConnections.id });
    if (claimed.length === 0)
      return refuse("Remove the current sending address before adding another.");
  } catch (err) {
    if (isUniqueConstraintError(err)) return refuse(TAKEN);
    throw err;
  }

  try {
    await createDomainIdentity(config, { domain, selector, privateKey });
  } catch (err) {
    await db
      .update(stripeConnections)
      .set(NO_SENDER_DOMAIN)
      .where(heldBy({ id: own.id, selector }));
    logEvent("sender_domain_create_failed", { error: errorMessage(err) }, { level: "error" });
    return refuse("The domain could not be added. Try again in a few minutes.");
  }
  return { ok: true, status: "pending" };
}

/** Read the domain's state from SES and store it. */
async function refresh(
  env: Env,
  config: SesConfig,
  claim: Claim,
  now: Date,
): Promise<SenderDomainStatus> {
  const found = await domainVerification(config, claim.domain);
  if (found === "unknown") return claim.status;
  const status =
    found === "verified" ? "verified" : claim.status === "pending" ? "pending" : "lost";
  if (status === claim.status) return status;
  const changed = await getDb(env)
    .update(stripeConnections)
    .set({ senderDomainStatus: status })
    .where(and(heldBy(claim), eq(stripeConnections.senderDomainStatus, claim.status)))
    .returning({ id: stripeConnections.id });
  if (status === "lost" && changed.length > 0) await notifyLost(env, claim, now);
  return status;
}

export async function checkSenderDomain(
  env: Env,
  accountId: string,
  now: Date,
): Promise<SenderDomainResult> {
  const config = sesConfig(env);
  if (!config) return refuse(SENDER_DOMAIN_UNAVAILABLE);
  const claim = claimOf(await primaryConnection(getDb(env), accountId));
  if (!claim) return refuse("There is no sending address to check.");
  try {
    return { ok: true, status: await refresh(env, config, claim, now) };
  } catch (err) {
    logEvent("sender_domain_check_failed", { error: errorMessage(err) }, { level: "error" });
    return refuse("The domain could not be checked. Try again in a few minutes.");
  }
}

/** Drop the claim, so mail goes from Foxhound's address at once, then SES's identity. */
export async function removeSenderDomain(env: Env, accountId: string): Promise<SenderDomainResult> {
  const db = getDb(env);
  const claim = claimOf(await primaryConnection(db, accountId));
  if (claim) {
    await db.update(stripeConnections).set(NO_SENDER_DOMAIN).where(heldBy(claim));
    await dropIdentities(env, [claim.domain]);
  }
  return { ok: true, status: null };
}

/** Delete the SES identities of released domains. Never throws: one left behind sends nothing, because no claim names
 *  it, and the domain's next claim replaces it. */
export async function dropIdentities(env: Env, domains: readonly string[]): Promise<void> {
  const config = sesConfig(env);
  if (!config) return;
  for (const domain of domains) {
    try {
      await deleteDomainIdentity(config, domain);
    } catch (err) {
      logEvent("sender_domain_delete_failed", { error: errorMessage(err) }, { level: "error" });
    }
  }
}

async function notifyLost(env: Env, claim: Claim, now: Date): Promise<void> {
  const [account] = await getDb(env)
    .select({ to: accounts.notificationEmail })
    .from(accounts)
    .where(eq(accounts.id, claim.accountId))
    .limit(1);
  if (!account?.to) return;
  await processEmailJob(env, {
    accountId: claim.accountId,
    to: account.to,
    fromName: "Foxhound",
    subject: `Emails are no longer going out from ${claim.address}`,
    notice: {
      title: `The DNS record for ${claim.domain} is missing.`,
      body: [
        `Foxhound can no longer send from ${claim.address}, because the DNS record that allows it was not found.`,
        "Emails to your customers are still going out, from Foxhound's own address. Put the record back and they go from yours again.",
      ],
      action: { label: "See the record", url: `${appOrigin(env)}/settings/email` },
    },
    template: LOST_TEMPLATE,
    audience: "merchant",
    unsubscribeToken: "",
    physicalAddress: "",
    idempotencyKey: `${LOST_TEMPLATE}:${claim.selector}:${now.getTime()}`,
  });
}

/** The daily check of every claim: a record that went missing, or came back, or was published since. */
export async function checkSenderDomains(
  env: Env,
  now: Date,
): Promise<{ checked: number; changed: number; failed: string[] }> {
  const result = { checked: 0, changed: 0, failed: [] as string[] };
  const config = sesConfig(env);
  if (!config) return result;
  const rows = await getDb(env)
    .select(claimColumns)
    .from(stripeConnections)
    .where(
      and(
        isNotNull(stripeConnections.senderDkimSelector),
        isNull(stripeConnections.disconnectedAt),
      ),
    );
  for (const row of rows) {
    const claim = claimOf(row);
    if (!claim) continue;
    result.checked += 1;
    try {
      if ((await refresh(env, config, claim, now)) !== claim.status) result.changed += 1;
    } catch (err) {
      result.failed.push(`${claim.id}: ${errorMessage(err)}`);
    }
  }
  return result;
}
