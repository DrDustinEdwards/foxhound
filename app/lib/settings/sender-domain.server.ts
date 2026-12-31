import { errorMessage, logEvent } from "@dustinedwards/site-runtime/log";
import { and, asc, eq, gt, isNotNull, isNull, like, ne, or } from "drizzle-orm";

import { accounts, type Db, emailSends, getDb, stripeConnections } from "~/db";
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

// A merchant's own sending address. Each claim has its own DKIM key, so only this claim's DNS record verifies it,
// never one left by a former holder.
//   - pending: anyone can type any domain, so many accounts may claim one; none blocks another or reaches SES
//     (one identity per domain). We look for the record ourselves.
//   - proven: the record is there, so one account per domain from here (unique index) and SES gets the key. Another
//     account's verified domain stays theirs; only someone who has proved it too is told so.
//   - verified, lost: what SES says since.
//
// On LOST, mail goes from Foxhound's address rather than being held (a recovery email is only worth sending while
// the payment can be saved). The merchant is emailed once; the address returns when the record does.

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
  /** Encrypted; null once SES has verified the domain with it. */
  sealedKey: string | null;
  status: SenderDomainStatus;
}

type Row = { [K in keyof Claim]: Claim[K] | null };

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

/** Matches only while the row still holds this claim. */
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

/** 2048-bit is the most SES takes; bare base64, as SES and the DNS record want. */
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

/** On the account's primary connection. */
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

async function recordPublished(claim: Claim): Promise<boolean> {
  const texts = await lookupTxt(`${claim.selector}._domainkey.${claim.domain}`);
  return texts.some((text) => text.replace(/\s/g, "").split(";").includes(`p=${claim.publicKey}`));
}

/** False when another account has it verified. */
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
  const keeps =
    holder?.status === "verified" && !holder.disconnectedAt && holder.accountId !== claim.accountId;
  if (keeps) return false;
  const take = db
    .update(stripeConnections)
    .set({ senderDomainStatus: "proven" })
    .where(and(heldBy(claim), eq(stripeConnections.senderDomainStatus, "pending")))
    .returning({ id: stripeConnections.id });
  // The unique index decides a race. One batch, so the former holder is cleared only if the domain is taken.
  try {
    if (!holder) return (await take).length > 0;
    const [, taken] = await db.batch([
      db
        .update(stripeConnections)
        .set(NO_SENDER_DOMAIN)
        .where(and(heldBy(holder), eq(stripeConnections.senderDomainStatus, holder.status!))),
      take,
    ]);
    return taken.length > 0;
  } catch (err) {
    if (isUniqueConstraintError(err)) return false;
    throw err;
  }
}

/** "taken": its record was found, but the domain is another account's. */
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
  if (status === known) {
    if (status === "lost") await retryNotice(env, claim);
    return status;
  }
  const changed = await db
    .update(stripeConnections)
    .set({ senderDomainStatus: status, senderDkimPrivateKey: null })
    .where(and(heldBy(claim), eq(stripeConnections.senderDomainStatus, known)))
    .returning({ id: stripeConnections.id });
  if (status === "lost" && changed.length > 0) {
    await notifyLost(env, claim, `${LOST_TEMPLATE}:${claim.selector}:${now.getTime()}`);
  }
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

/** Drop the claim first, so mail moves to Foxhound's address at once, then SES's identity. */
export async function removeSenderDomain(env: Env, accountId: string): Promise<SenderDomainResult> {
  const db = getDb(env);
  const claim = claimOf(await primaryConnection(db, accountId));
  if (claim) {
    const cleared = await db
      .update(stripeConnections)
      .set(NO_SENDER_DOMAIN)
      .where(heldBy(claim))
      .returning({ id: stripeConnections.id });
    // Only a proven claim has an SES identity; a pending one has none, and another account may.
    if (cleared.length > 0 && claim.status !== "pending") {
      const [newer] = await db
        .select({ id: stripeConnections.id })
        .from(stripeConnections)
        .where(
          and(
            eq(stripeConnections.senderDomain, claim.domain),
            ne(stripeConnections.senderDomainStatus, "pending"),
          ),
        )
        .limit(1);
      if (!newer) await dropIdentities(env, [claim.domain]);
    }
  }
  return { ok: true, status: null };
}

/** Never throws: a leftover identity sends nothing, and the domain's next claim replaces it. */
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

/** A "domain lost" email the provider refused is sent again, under its own key, while the domain stays lost. */
async function retryNotice(env: Env, claim: Claim): Promise<void> {
  const [refused] = await getDb(env)
    .select({ key: emailSends.idempotencyKey })
    .from(emailSends)
    .where(
      and(
        eq(emailSends.accountId, claim.accountId),
        like(emailSends.idempotencyKey, `${LOST_TEMPLATE}:${claim.selector}:%`),
        eq(emailSends.status, "pending"),
        isNotNull(emailSends.error),
      ),
    )
    .limit(1);
  if (refused?.key) await notifyLost(env, claim, refused.key);
}

async function notifyLost(env: Env, claim: Claim, idempotencyKey: string): Promise<void> {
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
    idempotencyKey,
  });
}

/** The most claims one daily run looks up; past it, each day takes the next ones in turn. */
const CHECKS_PER_RUN = 200;

/** Daily: every claim but old pending ones, up to the limit. */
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
    )
    .orderBy(asc(stripeConnections.id));
  const from = rows.length
    ? (Math.floor(now.getTime() / DAY_MS) * CHECKS_PER_RUN) % rows.length
    : 0;
  const todays = [...rows.slice(from), ...rows.slice(0, from)].slice(0, CHECKS_PER_RUN);
  for (const row of todays) {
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
