import { isEmail } from "@dustinedwards/site-runtime/email";

// The words and rules of a merchant's own sending address, client-safe; sender-domain.server.ts claims and checks it.

export type SenderDomainStatus = "pending" | "proven" | "verified" | "lost";

/** What /settings/email shows of a claim. */
export interface SenderDomainView {
  address: string;
  status: SenderDomainStatus;
  /** The one DNS record to publish, a TXT. */
  recordName: string;
  recordValue: string;
}

export const SENDER_DOMAIN_UNAVAILABLE = "Sending from your own domain is not available yet.";

/** A connection row's columns with no claim on them. */
export const NO_SENDER_DOMAIN = {
  senderDomain: null,
  senderAddress: null,
  senderDkimSelector: null,
  senderDkimPublicKey: null,
  senderDkimPrivateKey: null,
  senderDomainStatus: null,
  senderDomainClaimedAt: null,
};

const FOXHOUND_DOMAIN = "foxhoundapp.com";

/** Mailbox providers whose DNS no merchant can edit, so the claim could never verify. */
const MAILBOX_PROVIDERS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "yahoo.com",
  "icloud.com",
  "me.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
]);

export function parseSenderAddress(
  value: unknown,
): { ok: true; address: string; domain: string } | { ok: false; error: string } {
  const address = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!isEmail(address)) {
    return { ok: false, error: "Enter a full email address, such as billing@yourapp.com." };
  }
  const domain = address.slice(address.lastIndexOf("@") + 1);
  if (domain === FOXHOUND_DOMAIN || domain.endsWith(`.${FOXHOUND_DOMAIN}`)) {
    return { ok: false, error: "That domain belongs to Foxhound. Use your own." };
  }
  if (MAILBOX_PROVIDERS.has(domain)) {
    return {
      ok: false,
      error: `Use an address at your own domain. ${domain} does not let you add the DNS record this needs.`,
    };
  }
  return { ok: true, address, domain };
}
