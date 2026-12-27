import { AUDIT_TOKEN_TTL_SECONDS, STRIPE_AUDIT_SCOPE } from "~/lib/stripe/constants";

// Stripe gives read_only only to Extensions, so the audit asks for read_write, only reads, and revokes it after
// AUDIT_TOKEN_TTL_SECONDS unless the Stripe account is connected (lib/audit/grant-revoke.server.ts). Apart from
// audit-copy.ts so a component can import it without the /audit copy.

export const AUDIT_GRANT_MINUTES = Math.round(AUDIT_TOKEN_TTL_SECONDS / 60);

export const AUDIT_SCOPE_WORDS = STRIPE_AUDIT_SCOPE.split("_").join(" and ");

export const AUDIT_ACCESS_CHIP = `Reads only · Disconnects after ${AUDIT_GRANT_MINUTES} minutes`;

export const AUDIT_ACCESS_ASK = `Stripe asks for full (${AUDIT_SCOPE_WORDS}) access. Stripe no longer offers read-only access to platforms like Foxhound.`;

export const AUDIT_ACCESS_ENDS = `Foxhound disconnects itself after ${AUDIT_GRANT_MINUTES} minutes unless you connect a Foxhound account.`;

export const AUDIT_ACCESS_PROMISE = `Foxhound only reads during the audit. ${AUDIT_ACCESS_ENDS}`;
