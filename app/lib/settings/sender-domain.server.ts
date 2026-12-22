import { errorMessage, logEvent } from "@dustinedwards/site-runtime/log";
import { and, eq, gt, isNotNull, isNull, ne, or } from "drizzle-orm";

import { accounts, type Db, getDb, stripeConnections } from "~/db";
import { appOrigin } from "~/lib/app-origin";
import { DAY_MS } from "~/lib/constants";
import { lookupTxt } from "~/lib/dns";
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
import { decryptToken, encryptToken } from "~/lib/stripe/encryption";

import {
  NO_SENDER_DOMAIN,
  parseSenderAddress,
  SENDER_DOMAIN_UNAVAILABLE,
  type SenderDomainStatus,
  type SenderDomainView,
} from "./sender-domain";

// A merchant's own sending address. Adding one makes a claim with a DKIM key of its own, so only the DNS record published
// for this claim verifies it. Records a former holder left behind, or published for someone else's claim, never do.
//   - pending: anyone can type any domain, so any number of accounts may have a pending claim on one, and none of them
//     keeps another out or reaches SES, which holds one identity per domain. We look for the record in DNS ourselves.
//   - proven: the record is there, so the domain is this merchant's: one account per domain from here (a unique index),
//     and SES is given the key. A domain another account has verified stays theirs, and only someone who has just
//     proved it is theirs too is told so.
//   - verified, lost: what SES says of it since.
//
// WHEN VERIFICATION IS LOST the mail goes from Foxhound's address instead of being held: a recovery email is worth
// sending only while the payment can still be saved, and Foxhound's address is what the merchant used before. The
// merchant is emailed once, and the address comes back by itself when the record does.

/** A pending claim older than this is looked up only when its merchant presses Check. */
const PENDING_CLAIM_MS = 30 * DAY_MS;

const LOST_TEMPLATE = "sender_domain_lost";

const claimColumns = {
  id: stripeConnections.id,
  accountId: stripeConnections.accountId,
  domain: stripeConnections.senderDomain,
  address: stripeConnections.senderAddress,
  selector: stripeConnections.senderDkimSelector,
  publicKey: stripeConnections.senderDkimPublicKey,
  sealedKey: stripeConnections.senderDkimPrivateKey,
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
  /** The private key, encrypted; null once SES has verified the domain with it. */
  sealedKey: string | null;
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

const TAKEN =
  "Your record was found, but that domain is already verified on another Foxhound account. Remove it there first.";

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

/** Claim the address's domain for the account's primary connection. */
export async function addSenderDomain(
  env: Env,
  accountId: string,
  value: unknown,
  now: Date,
): Promise<SenderDomainResult> {
  if (!sesConfig(env)) return refuse(SENDER_DOMAIN_UNAVAILABLE);
  const parsed = parseSenderAddress(value);
  if (!parsed.ok) return parsed;

  const db = getDb(env);
  const own = await primaryConnection(db, accountId);
  if (!own) return refuse("Connect Stripe before adding a sending address.");
  const { privateKey, publicKey } = await dkimKeyPair();
  const claimed = own.selector
    ? []
    : await db
        .update(stripeConnections)
        .set({
          senderDomain: parsed.domain,
          senderAddress: parsed.address,
          senderDkimSelector: `fh${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
          senderDkimPublicKey: publicKey,
          senderDkimPrivateKey: await encryptToken(env, privateKey),
          senderDomainStatus: "pending",
          senderDomainClaimedAt: now,
        })
        .where(heldBy(own))
        .returning({ id: stripeConnections.id });
  return claimed.length > 0
    ? { ok: true, status: "pending" }
    : refuse("Remove the current sending address before adding another.");
}

/** Whether the claim's own record is in DNS. */
async function recordPublished(claim: Claim): Promise<boolean> {
  const texts = await lookupTxt(`${claim.selector}._domainkey.${claim.domain}`);
  return texts.some((text) => text.replace(/\s/g, "").split(";").includes(`p=${claim.publicKey}`));
}

/** Make a claim whose record was found the domain's one holder. False when another account has it verified. */
async function takeDomain(db: Db, claim: Claim): Promise<boolean> {
  const [holder] = await db
    .select(claimColumns)
    .from(stripeConnections)
    .where(
      and(
        eq(stripeConnections.senderDomain, claim.domain),
        ne(stripeConnections.senderDomainStatus, "pending"),
      ),
    )
    .limit(1);
  if (holder) {
    const keeps =
      holder.status === "verified" &&
      !holder.disconnectedAt &&
      holder.accountId !== claim.accountId;
    if (keeps) return false;
    await db
      .update(stripeConnections)
      .set(NO_SENDER_DOMAIN)
      .where(and(heldBy(holder), eq(stripeConnections.senderDomainStatus, holder.status!)));
  }
  // The unique index decides a race.
  try {
    const taken = await db
      .update(stripeConnections)
      .set({ senderDomainStatus: "proven" })
      .where(and(heldBy(claim), eq(stripeConnections.senderDomainStatus, "pending")))
      .returning({ id: stripeConnections.id });
    return taken.length > 0;
  } catch (err) {
    if (isUniqueConstraintError(err)) return false;
    throw err;
  }
}

/** Bring a claim up to date with DNS and SES. "taken": its record was found, but the domain is another account's. */
async function refresh(
  env: Env,
  config: SesConfig,
  claim: Claim,
  now: Date,
): Promise<SenderDomainStatus | "taken"> {
  const { domain, selector, sealedKey } = claim;
  const db = getDb(env);
  let known = claim.status;
  if (known === "pending") {
    if (!(await recordPublished(claim))) return "pending";
    if (!(await takeDomain(db, claim))) return "taken";
    known = "proven";
  }
  const found = await domainVerification(config, { domain, selector });
  if (known === "proven" && found === "absent" && sealedKey) {
    await createDomainIdentity(config, {
      domain,
      selector,
      privateKey: await decryptToken(env, sealedKey),
    });
    return "proven";
  }
  if (found === "unknown") return known;
  const status = found === "verified" ? "verified" : known === "proven" ? "proven" : "lost";
  if (status === known) return status;
  const changed = await db
    .update(stripeConnections)
    .set({ senderDomainStatus: status, senderDkimPrivateKey: null })
    .where(and(heldBy(claim), eq(stripeConnections.senderDomainStatus, known)))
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
    const status = await refresh(env, config, claim, now);
    return status === "taken" ? refuse(TAKEN) : { ok: true, status };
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
    // SES's identity is a proven claim's; a pending one has none, and another account may.
    if (claim.status !== "pending") await dropIdentities(env, [claim.domain]);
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

/** The daily check of every claim but the old pending ones: a record that went missing, or came back, or was published since. */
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
        or(
          ne(stripeConnections.senderDomainStatus, "pending"),
          gt(stripeConnections.senderDomainClaimedAt, new Date(now.getTime() - PENDING_CLAIM_MS)),
        ),
      ),
    );
  for (const row of rows) {
    const claim = claimOf(row);
    if (!claim) continue;
    result.checked += 1;
    try {
      const status = await refresh(env, config, claim, now);
      if (status !== "taken" && status !== claim.status) result.changed += 1;
    } catch (err) {
      result.failed.push(`${claim.id}: ${errorMessage(err)}`);
    }
  }
  return result;
}
