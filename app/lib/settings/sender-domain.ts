import { isEmail } from "@dustinedwards/site-runtime/email";

// Client-safe; sender-domain.server.ts claims and checks.

export type SenderDomainStatus = "pending" | "proven" | "verified" | "lost";

export interface SenderDomainView {
  address: string;
  status: SenderDomainStatus;
  /** A TXT record. */
  recordName: string;
  recordValue: string;
}

export const SENDER_DOMAIN_UNAVAILABLE = "Sending from your own domain is not available yet.";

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

/** No merchant can edit their DNS, so the claim could never verify. */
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
